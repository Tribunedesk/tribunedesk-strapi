# Sandbox: https://demo-strapi.tribunedesk.com

The demo app (`demo/`) with the plugin, on the Tribune Desk cluster, in its own namespace
`tribunedesk-strapi-demo`. Demo data only; the pages send `noindex` and `robots.txt` blocks
everything. The admin (`/admin`) has Strapi's own login.

## Pieces

- `ghcr.io/tribunedesk/tribunedesk-strapi-demo:<sha>` and `:main`, built by
  `.github/workflows/demo-image.yml` on every push to `main`.
- PostgreSQL 16 and Strapi, each with a `csi-rbd-sc` volume (database, uploads).
- An Ingress for `demo-strapi.tribunedesk.com`. Cloudflare proxies `*.tribunedesk.com` to the
  cluster's ingress and ends TLS, so no DNS record or certificate is needed.
- The secret `strapi-demo` (Strapi keys, database password, the demo admin, the Tribune Desk
  secret and token), made by `make-secret.py`, never in the repository.

## First deploy

```bash
export KUBECONFIG=~/.kube/headlinesforge.yaml
kubectl apply -f deploy/sandbox/namespace.yaml
# The image is private in GHCR: the namespace pulls with the cluster's GHCR secret.
kubectl get secret ghcr-pull-secret -n headlinesforge -o json \
  | python -c "import json,sys; s=json.load(sys.stdin); s['metadata']={'name':'ghcr-pull-secret','namespace':'tribunedesk-strapi-demo'}; print(json.dumps(s))" \
  | kubectl apply -f -
kubectl patch serviceaccount default -n tribunedesk-strapi-demo -p '{"imagePullSecrets":[{"name":"ghcr-pull-secret"}]}'
python deploy/sandbox/make-secret.py
kubectl apply -f deploy/sandbox/postgres.yaml -f deploy/sandbox/strapi.yaml -f deploy/sandbox/ingress.yaml
kubectl rollout status deploy/strapi -n tribunedesk-strapi-demo --timeout=600s
# The demo admin, from the secret (the values never leave the pod):
kubectl exec -n tribunedesk-strapi-demo deploy/strapi -- sh -c \
  'node node_modules/@strapi/strapi/bin/strapi.js admin:create-user --email="$DEMO_ADMIN_EMAIL" --password="$DEMO_ADMIN_PASSWORD" --firstname=Demo --lastname=Tribune'
```

The admin password: `kubectl get secret strapi-demo -n tribunedesk-strapi-demo -o jsonpath='{.data.DEMO_ADMIN_PASSWORD}' | base64 -d`.

## New version

```bash
kubectl set image deploy/strapi strapi=ghcr.io/tribunedesk/tribunedesk-strapi-demo:<sha> -n tribunedesk-strapi-demo
```

## Connecting the demo newsroom

1. In Tribune Desk (demo organization): the webhook address
   `https://demo-strapi.tribunedesk.com/api/tribunedesk/webhook`, an active signing secret, a token
   with `articles:read`, `articles:write`, `media:read`, `media:write`, `settings:read`,
   `backfill:write`; the integration and the media library enabled; `demo-strapi.tribunedesk.com`
   added to the organization's file hosts; the "read more" box on.
2. Put the secret and the token into the cluster secret (or paste them in Settings → Tribune Desk):
   `kubectl edit secret strapi-demo -n tribunedesk-strapi-demo` (`TD_WEBHOOK_SECRET`,
   `TD_CMS_TOKEN`, base64), then `kubectl rollout restart deploy/strapi -n tribunedesk-strapi-demo`.

## The show

"Send to CMS" in Tribune Desk → a draft in Strapi (Content Manager → Article) with its "Edit in
CMS" link → Publish in Strapi → the article at `https://demo-strapi.tribunedesk.com/artykul/<slug>`
(AI label in `<head>`, "read more" box) → its link in Tribune Desk. The list of published
articles: `/artykuly`.

## Removing it

`kubectl delete namespace tribunedesk-strapi-demo` removes everything, the volumes included.
