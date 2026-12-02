# Quick start with Nginx Proxy Manager

The fastest way to a Photobox with a valid HTTPS certificate: the ready-made image from the GitHub Container Registry, [Nginx Proxy Manager](https://nginxproxymanager.com/) as reverse proxy and a free certificate from Let's Encrypt. No build, no config file to edit by hand apart from one address.

## What you need

- A server in the same network as the printer, with Docker or Podman (any Linux PC, a Raspberry Pi 4/5, a NAS with container support). The image exists for amd64 and arm64.
- A domain or subdomain, such as `photobox.example.org`, whose DNS A record (and AAAA, if you use IPv6) points to your public IP address. A dynamic DNS name works too.
- Ports **80** and **443** forwarded in your router to the server. Let's Encrypt checks the domain over port 80.

Do not forward port 81 (admin UI of Nginx Proxy Manager) or 3000.

## 1. Start

```
mkdir photobox && cd photobox
curl -fsSLO https://raw.githubusercontent.com/containerguy/photobox/main/deploy/npm/docker-compose.yml
docker compose up -d          # or: podman compose up -d
```

No `.env` file is needed. Address, home network, time zone, printer, sign-in, mail and backup are set in the [First-use setup](First-use-setup) in step 3. Values you set as environment variables in the compose file are fixed and win.

This starts two containers: `npm` (Nginx Proxy Manager, ports 80, 443 and 81) and `photobox`. The Photobox has no published port. Only Nginx Proxy Manager reaches it inside the container network.

## 2. Set up the proxy host

1. Open `http://<server address>:81` in the home network and sign in to Nginx Proxy Manager. Current versions ask you to create an admin account. Older ones start with `admin@example.com` / `changeme`, change that right away.
2. **Hosts, Proxy Hosts, Add Proxy Host**:
   - Domain Names: `photobox.example.org`
   - Scheme: `http`, Forward Hostname / IP: `photobox`, Forward Port: `3000`
   - Block Common Exploits: on
3. Tab **SSL**: "Request a new SSL Certificate", plus "Force SSL", "HTTP/2 Support" and "HSTS Enabled". Agree to the Let's Encrypt terms and save. The certificate is renewed automatically.
4. Tab **Advanced**, so photos from phones fit through:
   ```
   client_max_body_size 15m;
   ```

Open `https://photobox.example.org`. You should see the Photobox with a valid certificate.

## 3. First-use setup

The Photobox writes a one-time setup link to its log:

```
docker compose logs photobox | grep -A1 Setup
```

Open the link and follow the [First-use setup](First-use-setup). Enter `https://photobox.example.org` (your domain) as public address; the installer suggests the address you opened it with.

![First-use setup: admin access](images/setup-access.png)

## Home network detection

Some functions only work from the home network: the local admin password (emergency access) and optionally the print approval. Nginx Proxy Manager passes on the real visitor address, and the default trusted proxies (`loopback, uniquelocal`) cover the container network. Check it in the admin area under **Log**: a request from your phone over mobile data must show a public address.

If you open the public domain from inside your home network, many routers send the request out and back in (NAT loopback). The Photobox then sees the router's public address and does not treat you as being at home. The fix is a local DNS entry, for example in the router, Pi-hole or AdGuard Home, that points `photobox.example.org` to the server's address in the home network.

In a DMZ or a network that is not your home network, set the home network in the installer (or later under Settings, Server) to the real one, such as `192.168.1.0/24`.

## Printer

The Photobox container reaches printers in the home network through the server. Enter the printer's IP address in the installer, or add it later in the admin area under **Printers**. More under [Printers](Printers).

## Updates and backup

```
docker compose pull && docker compose up -d
```

`:latest` is always the newest release. To update only when you decide, put a version in the compose file, such as `ghcr.io/containerguy/photobox:2.1`. The releases are listed on the [releases page](https://github.com/containerguy/photobox/releases).

Back up the volume `photobox-data` (database, photos and key) and the folders `npm/data` and `npm/letsencrypt`.

## Without Nginx Proxy Manager

Any reverse proxy with HTTPS works, for example Caddy, Traefik or an existing nginx. See [Installation](Installation).
