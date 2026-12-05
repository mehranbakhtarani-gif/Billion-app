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

## Native Windows host (without Docker)

Docker is optional. The launcher supports Windows PowerShell 5.1 and PowerShell 7; install Node.js LTS on the Windows laptop:

1. Put the trusted TLS certificate at `certs/fullchain.pem` and its private key at `certs/privkey.pem` inside this directory. The certificate SAN must match the LAN hostname or IP address that the Android phones will use.
2. Open PowerShell in this directory and run `./start-windows.ps1`.
3. On first run, the script installs the PeerJS server globally (if needed), generates a persistent random PeerServer key, and starts the service on TCP port 9000.
4. Keep the PowerShell window open while the phones need local synchronization. The generated key is stored in the ignored `.peerjs-key` file; copy the displayed value into Billion's PeerServer key field on all three devices.
5. Allow inbound TCP port 9000 on the Windows Private network profile if Windows Firewall prompts. Do not expose this port to Public networks.

This launcher deliberately fails if the TLS files are missing. An HTTPS PWA cannot reliably open insecure WebSocket signaling at a private LAN IP. A self-signed certificate is not sufficient unless its issuing CA is explicitly trusted on the Android phones and Windows. The hostname must also resolve to the laptop's current LAN IP on that Wi-Fi network. If the laptop's IP changes, update the local DNS mapping or use a stable DHCP reservation.

For the native Windows launcher, set Billion's signaling URL to `https://<LAN_HOSTNAME_OR_IP>:9000/peerjs`. The app's PeerServer key must match the generated key. Empty ICE configuration is suitable for initial same-LAN tests; cross-network connections need reachable STUN/TURN services.

### Operating modes and peer sync

Billion's Local operating mode disables cloud push/pull only. It must not disable the PeerJS mesh: devices on the same Wi-Fi/LAN or reachable domestic network should continue exchanging data without public internet access. Hybrid and Online modes also keep P2P enabled; cloud synchronization is an independent path. If a device is not paired to one of the three allowed peer IDs, no mesh session is started.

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
