"""Self-signed HTTPS certificate for the local network.

Phone browsers only allow microphone access on https:// pages, so the phone-mic
feature needs the server to run with a certificate. This creates one in
certs/ the first time, and makes a new one if the laptop's LAN IP changes.

Run directly to just create the certificate:
    python https_cert.py
"""

import datetime
import ipaddress
import os
import socket
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

CERT_DIR = Path(__file__).resolve().parent / "certs"
CERT_FILE = CERT_DIR / "cert.pem"
KEY_FILE = CERT_DIR / "key.pem"


def _covers_ip(lan_ip):
    """True if the existing certificate already lists this LAN IP."""
    try:
        cert = x509.load_pem_x509_certificate(CERT_FILE.read_bytes())
        names = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        not_expired = cert.not_valid_after_utc > datetime.datetime.now(datetime.timezone.utc)
    except (OSError, ValueError, x509.ExtensionNotFound):
        return False
    return not_expired and (lan_ip is None or ipaddress.ip_address(lan_ip) in names.get_values_for_type(x509.IPAddress))


def ensure_certificate(lan_ip):
    """Create certs/cert.pem and certs/key.pem if needed. Returns (cert_path, key_path)."""
    if KEY_FILE.exists() and _covers_ip(lan_ip):
        return CERT_FILE, KEY_FILE

    hostname = socket.gethostname()
    alt_names = [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    if hostname and hostname != "localhost":
        alt_names.append(x509.DNSName(hostname))
    if lan_ip:
        alt_names.append(x509.IPAddress(ipaddress.ip_address(lan_ip)))

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Karaoke Night (local)")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=825))
        .add_extension(x509.SubjectAlternativeName(alt_names), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .sign(key, hashes.SHA256())
    )

    CERT_DIR.mkdir(exist_ok=True)
    KEY_FILE.write_bytes(key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.TraditionalOpenSSL,
        serialization.NoEncryption(),
    ))
    os.chmod(KEY_FILE, 0o600)
    CERT_FILE.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    print(f"Created a self-signed HTTPS certificate in {CERT_DIR}", flush=True)
    return CERT_FILE, KEY_FILE


if __name__ == "__main__":
    from main import get_lan_ip

    cert_path, key_path = ensure_certificate(get_lan_ip())
    print(f"Certificate: {cert_path}\nKey:         {key_path}")
