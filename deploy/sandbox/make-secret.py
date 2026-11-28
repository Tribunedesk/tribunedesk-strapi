"""Creates (or completes) the Kubernetes secret of the demo without printing any value.

Run once: python deploy/sandbox/make-secret.py
Strapi's keys, the database password and the demo admin's password are generated here and
kept only in the cluster. An existing secret keeps its values; TD_WEBHOOK_SECRET and
TD_CMS_TOKEN stay empty until set (kubectl edit, or the settings screen).
"""

import base64
import json
import secrets
import subprocess

NS = "tribunedesk-strapi-demo"
NAME = "strapi-demo"


def gen(n: int = 24) -> str:
    return secrets.token_urlsafe(n)


def main() -> None:
    got = subprocess.run(
        ["kubectl", "get", "secret", NAME, "-n", NS, "-o", "json"],
        capture_output=True, text=True, check=False,
    )
    current = {}
    if got.returncode == 0:
        data = json.loads(got.stdout).get("data", {})
        current = {k: base64.b64decode(v).decode("utf-8") for k, v in data.items()}
    wanted = {
        "APP_KEYS": ",".join(gen() for _ in range(4)),
        "API_TOKEN_SALT": gen(),
        "ADMIN_JWT_SECRET": gen(),
        "TRANSFER_TOKEN_SALT": gen(),
        "JWT_SECRET": gen(),
        "ENCRYPTION_KEY": secrets.token_hex(16),
        "DATABASE_PASSWORD": gen(),
        "DEMO_ADMIN_EMAIL": "demo@tribunedesk.com",
        "DEMO_ADMIN_PASSWORD": gen(12) + "A1!",
        "TD_WEBHOOK_SECRET": "",
        "TD_CMS_TOKEN": "",
    }
    merged = {**wanted, **current}
    manifest = {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": NAME, "namespace": NS},
        "type": "Opaque",
        "stringData": merged,
    }
    subprocess.run(["kubectl", "apply", "-f", "-"], input=json.dumps(manifest), text=True, check=True)
    print(f"secret {NS}/{NAME}: {len(merged)} keys, {len(merged) - len(current)} new")


if __name__ == "__main__":
    main()
