---
title: Install with Docker Compose
description: Install Nacho on a single Linux server with Docker Compose, step by step, with HTTPS.
---

With Docker Compose, Nacho runs on one server: the application, its database, the storage for files, and a web server that gets the HTTPS certificates by itself.

## Before you start

- A Linux server with [Docker Engine](https://docs.docker.com/engine/install/) 27 or newer and its Compose plugin. Rootless Docker does not fit: Nacho would see the same address for everybody.
- Two host names that point to this server, here `chat.example.com` and `files.chat.example.com`.
- Ports 80 and 443 free on the server and reachable from the internet, for the certificates.
- The address and login of an SMTP server.

## Install

1. Create a folder and fetch the two files of the latest release:

   ```sh
   mkdir nacho && cd nacho
   curl -fLO https://github.com/u-nik/nacho-chat/releases/latest/download/compose.yaml
   curl -fL -o .env https://github.com/u-nik/nacho-chat/releases/latest/download/env.example
   ```

2. Open `.env` and enter your host names and your SMTP server.

3. Generate the passwords and keys. Run this only once: the database keeps the first passwords.

   ```sh
   for name in POSTGRES_PASSWORD NACHO_MIGRATE_DB_PASSWORD NACHO_DB_PASSWORD \
     NACHO_NATS_PASSWORD NACHO_S3_SECRET_KEY NACHO_CAPTCHA_KEY; do
     echo "$name=$(openssl rand -hex 20)"
   done >> .env
   echo "NACHO_SECRET_KEYS=$(openssl rand -base64 32)" >> .env
   echo "NACHO_PUSH_VAPID_PRIVATE_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" >> .env
   chmod 600 .env
   ```

4. Start Nacho:

   ```sh
   docker compose up --detach --wait
   ```

   The command returns once everything runs. The certificates follow within a minute.

5. Open `https://chat.example.com`, [create your account](../start/account.md) and your first [space](../start/spaces.md). Send a message and upload a file: then you know that emails, both host names and the storage work.

Keep a copy of `.env` in a safe place, for example a password manager. Without it, a backup cannot be restored completely.

## Decide who may register

At first, everybody who can open the address can create an account. To limit that, create a file `nacho.env` next to `compose.yaml`, for example:

```sh
NACHO_REGISTRATION=domains
NACHO_REGISTRATION_DOMAINS=example.com
```

Then run `docker compose up --detach --wait` again. [Settings](./settings.md) lists what else goes into this file.

## Change the setup

Leave `compose.yaml` as it is, because an update replaces it. Put changes to the services into a file `compose.override.yaml`, which Docker Compose reads as well. For example, to run Nacho behind a web server that already uses ports 80 and 443:

```yaml
services:
  caddy: !reset null
  api:
    ports: ["127.0.0.1:8080:8080"]
  realtime:
    ports: ["127.0.0.1:8081:8080"]
  object-store:
    ports: ["127.0.0.1:9000:9000"]
```

Your web server then

- sends `/ws` on the first host name to port 8081, as a WebSocket, and everything else to port 8080,
- sends `/nacho/` on the second host name to port 9000 and adds the header `X-Content-Type-Options: nosniff`,
- passes the original `Host` header on, adds the address of the browser to `X-Forwarded-For`, and accepts uploads of 1 GB.

## If something does not work

| What you see | What to do |
| --- | --- |
| `docker compose up` names a missing variable | A value in `.env` is empty. Compare the file with `env.example`. |
| A service does not become healthy | `docker compose ps` shows which one, `docker compose logs api` why. |
| The browser warns about the certificate | `docker compose logs caddy`. Mostly a host name does not point to the server yet, or port 80 is closed. |
| No email arrives | `docker compose logs worker` shows what the SMTP server answers. |
| Uploading a file fails | The second host name does not point to the server, or a firewall blocks it. |

## Related pages

- [Backup and restore](./backup.md): set it up before people rely on Nacho.
- [Updates and maintenance](./maintenance.md)
- [Settings](./settings.md)
