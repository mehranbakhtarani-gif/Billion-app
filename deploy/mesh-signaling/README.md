# Billion domestic / local mesh signaling

This service provides **signaling only** for PeerJS. It does not store accounting data and does not relay WebRTC data-channel traffic. Accounting payloads remain end-to-end encrypted by Billion's mesh protocol.

## Deployment topology

- Deploy this service on a VPS or server reachable through Iran's domestic network for the domestic-internet path.
- For fully disconnected operation, run a second instance on the Windows laptop and connect both Android devices to the laptop's Wi-Fi hotspot or the same local Wi-Fi network.
- The PWA is HTTPS. Browsers block insecure WebSocket signaling from an HTTPS page, so the endpoint must use HTTPS/WSS with a certificate trusted by Android and Windows. Do not use a self-signed certificate unless it is installed as trusted on every device.
- PeerJS signaling alone does not solve NAT traversal. If devices are on separate networks, configure reachable STUN/TURN servers. A TURN server is required when direct ICE paths cannot be established.

## Start with Docker

1. Copy `.env.example` to `.env` and set a strong `PEERJS_KEY`.
2. Put a valid certificate and private key in `./certs/fullchain.pem` and `./certs/privkey.pem`.
3. Set `MESH_DOMAIN` to the certificate's hostname.
4. Run `docker compose up -d`.
5. Check `https://<MESH_DOMAIN>/peerjs/id`; it should return a generated peer id.

The PeerJS key is an access gate, not a substitute for application authentication. Keep the application mesh passphrase strong and use a private network / firewall.

## Configure Billion

In Billion: Settings → Local storage and 3-device P2P sync → Domestic / local signaling server.

Enter `https://<MESH_DOMAIN>`. If the service is mounted under a path, include that path, e.g. `https://<MESH_DOMAIN>/peerjs`.

For same-LAN testing, the laptop can host the signaling server, but the Android devices must be able to resolve and reach its address and trust its TLS certificate. A local IP with an untrusted/self-signed certificate will not work reliably from the installed HTTPS PWA.

## ICE configuration

The app accepts a JSON array of ICE servers. Example syntax only (replace with your own reachable server and credentials):

```json
[
  { "urls": "stun:YOUR_STUN_HOST:3478" },
  {
    "urls": "turns:YOUR_TURN_HOST:5349",
    "username": "SHORT_LIVED_USERNAME",
    "credential": "SHORT_LIVED_CREDENTIAL"
  }
]
```

Do not put a permanent TURN shared secret in the client. Use time-limited credentials from a protected credential endpoint. If no ICE servers are configured, host candidates can work on a shared LAN, but cross-network connections may fail.

## Operational limitations

- The domestic endpoint must be hosted in a network actually reachable through domestic routing. A server merely located in Iran is not proof of reachability.
- A local laptop signaling service is a fallback for devices on the same Wi-Fi / hotspot; it is not a nationwide relay.
- This template does not provision a VPS, DNS, TLS certificate, firewall rules, or TURN service. Those require infrastructure access and credentials from the operator.
