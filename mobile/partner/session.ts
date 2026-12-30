import { HttpClient, ApiError } from '../src/services/http';
import type { MobileLoginDevice } from '../src/services/installationIdentity';

type Tokens = { token: string; refreshToken: string };

export function enrollmentFromScan(value: string) {
  const match = /^MAPA-ENROLL:1:([^\s:@]+@[^\s:@]+):([a-f0-9]{64})$/.exec(value);
  if (!match || match[1]!.length > 254) throw new Error('Scan your private partner activation QR, not a payment code.');
  return { email: match[1]!, grant: match[2]! };
}

export class PartnerSession {
  private renewAt = 0;
  private pending?: Promise<void>;

  constructor(private http: HttpClient, private device: () => Promise<MobileLoginDevice>,
    private store: { read(): Promise<string | null>; write(token: string | null): Promise<void> }) {}

  private async authenticate(path: string, body: object) {
    const result = await this.http.request<Tokens>(`/auth/${path}`, 'POST',
      { ...body, device: await this.device(), clientType: 'mobile' }, false);
    if (!result.token || !result.refreshToken) throw new Error('Invalid partner session response.');
    await this.store.write(result.refreshToken);
    this.http.token = result.token;
    this.renewAt = Date.now() + 14 * 60_000;
  }

  async login(email: string, password: string, grant?: string) {
    if (grant) await this.http.request('/auth/activate', 'POST',
      { grant, password, clientType: 'mobile', device: await this.device() }, false);
    await this.authenticate('login', { email, password });
  }

  async restore() {
    const refreshToken = await this.store.read();
    if (!refreshToken) return false;
    try {
      await this.authenticate('refresh', { refreshToken });
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) await this.clear();
      throw error;
    }
  }

  private renew() {
    this.pending ??= this.restore().then(restored => {
      if (!restored) throw new ApiError('Sign in again.', 401);
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  async request<T>(path: string, method = 'GET', body?: object) {
    if (Date.now() >= this.renewAt) await this.renew();
    const sentToken = this.http.token;
    try {
      return await this.http.request<T>(path, method, body);
    } catch (error) {
      // Only retry an explicit pre-handler expiry, never an uncertain financial request.
      if (!(error instanceof ApiError) || error.status !== 401 || error.code !== 'DP_ACCESS_EXPIRED') throw error;
      if (sentToken === this.http.token) await this.renew();
      return this.http.request<T>(path, method, body);
    }
  }

  async clear() {
    this.http.token = null;
    this.renewAt = 0;
    await this.store.write(null);
  }

  async logout() {
    try { await this.request('/auth/session', 'DELETE'); }
    finally { await this.clear(); }
  }
}
