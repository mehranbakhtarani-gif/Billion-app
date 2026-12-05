export interface MeshIceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface MeshTransportConfig {
  signalingUrl: string;
  serverKey: string;
  iceServers: MeshIceServerConfig[];
}

export const MESH_TRANSPORT_CONFIG_KEY = 'holoo_apex_mesh_transport_v1';

export const DEFAULT_MESH_TRANSPORT_CONFIG: MeshTransportConfig = {
  signalingUrl: '',
  serverKey: 'peerjs',
  iceServers: [],
};

function isIceServer(value: unknown): value is MeshIceServerConfig {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const urls = row.urls;
  const validUrl = (item: unknown) =>
    typeof item === 'string' && /^(stun|stuns|turn|turns):/i.test(item.trim());
  const urlsValid = typeof urls === 'string'
    ? validUrl(urls)
    : Array.isArray(urls) && urls.length > 0 && urls.length <= 8 && urls.every(validUrl);
  return urlsValid &&
    (row.username === undefined || typeof row.username === 'string') &&
    (row.credential === undefined || typeof row.credential === 'string');
}

export function validateMeshTransportConfig(input: MeshTransportConfig): MeshTransportConfig {
  const signalingUrl = String(input.signalingUrl || '').trim();
  if (signalingUrl) {
    let parsed: URL;
    try {
      parsed = new URL(signalingUrl);
    } catch {
      throw new Error('آدرس سرور سیگنالینگ معتبر نیست.');
    }
    const localHost = ['localhost', '127.0.0.1'].includes(parsed.hostname) ||
      /^10\./.test(parsed.hostname) ||
      /^192\.168\./.test(parsed.hostname) ||
      /^172\.(1[6-9]|2[0-9]|3[01])\./.test(parsed.hostname);
    if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) {
      throw new Error('برای PWA امن، سرور سیگنالینگ باید HTTPS داشته باشد؛ فقط localhost در محیط توسعه می‌تواند HTTP باشد.');
    }
    if (parsed.protocol === 'http:' && !localHost) {
      throw new Error('برای سرور غیرمحلی، HTTPS الزامی است.');
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error('آدرس سرور نباید شامل نام کاربری، رمز، query یا fragment باشد.');
    }
  }
  if (!Array.isArray(input.iceServers) || input.iceServers.length > 8 || !input.iceServers.every(isIceServer)) {
    throw new Error('فهرست STUN/TURN معتبر نیست؛ فقط نشانی‌های stun:, stuns:, turn: یا turns: پذیرفته می‌شوند.');
  }
  const serverKey = String(input.serverKey || 'peerjs').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(serverKey)) throw new Error('کلید سرور باید فقط شامل حروف انگلیسی، عدد، خط تیره یا زیرخط باشد.');
  return {
    signalingUrl,
    serverKey,
    iceServers: input.iceServers.map((server) => ({
      urls: server.urls,
      ...(server.username ? { username: server.username } : {}),
      ...(server.credential ? { credential: server.credential } : {}),
    })),
  };
}

export function loadMeshTransportConfig(): MeshTransportConfig {
  try {
    const raw = localStorage.getItem(MESH_TRANSPORT_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_MESH_TRANSPORT_CONFIG, iceServers: [] };
    const parsed = JSON.parse(raw) as MeshTransportConfig;
    return validateMeshTransportConfig(parsed);
  } catch {
    return { ...DEFAULT_MESH_TRANSPORT_CONFIG, iceServers: [] };
  }
}

export function saveMeshTransportConfig(config: MeshTransportConfig): void {
  const validated = validateMeshTransportConfig(config);
  localStorage.setItem(MESH_TRANSPORT_CONFIG_KEY, JSON.stringify(validated));
}

export function resolveMeshPeerOptions() {
  const transport = loadMeshTransportConfig();
  if (!transport.signalingUrl) {
    // Compatibility mode for existing installations. This still depends on public PeerJS
    // signaling and public STUN; it is not the domestic/offline configuration.
    return {
      debug: 0,
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun2.l.google.com:19302' },
        ],
      },
    };
  }

  const endpoint = new URL(transport.signalingUrl);
  const path = endpoint.pathname.replace(/\/+$/, '') || '/';
  return {
    host: endpoint.hostname,
    port: endpoint.port ? Number(endpoint.port) : endpoint.protocol === 'https:' ? 443 : 80,
    path,
    key: transport.serverKey,
    secure: endpoint.protocol === 'https:',
    debug: 0,
    config: {
      iceServers: transport.iceServers,
      sdpSemantics: 'unified-plan',
    },
  };
}
