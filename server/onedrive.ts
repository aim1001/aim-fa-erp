import { storage } from "./storage";
import { notifyOnedrive } from "./telegram";

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const OAUTH_AUTHORITY = 'https://login.microsoftonline.com/common';
const OAUTH_TOKEN_URL = `${OAUTH_AUTHORITY}/oauth2/v2.0/token`;
const OAUTH_AUTH_URL = `${OAUTH_AUTHORITY}/oauth2/v2.0/authorize`;
const SCOPES = 'openid profile email offline_access Files.ReadWrite.All User.Read';

let cachedAccessToken: string | null = null;
let cachedTokenExpiry: number = 0;

// ── 연결 이상 알림 ──
// OneDrive 실패는 호출부 대부분이 로그만 남기고 넘어가서(폴더 없이 저장 계속) 끊겨도 아무도 모른다.
// 그래서 인증 단계의 실패는 여기서 직접 텔레그램으로 알린다. 정상→이상으로 바뀔 때 한 번, 복구되면 한 번.
const SOFT_FAILURE_THRESHOLD = 3; // 일시 오류(5xx·네트워크)는 연속 3번부터 이상으로 본다
let softFailures = 0;
let alertedReason: string | null = null;

function sendConnectionAlert(kind: "연결 끊김" | "연결 복구", lines: string[]): void {
  // 로컬 개발 서버는 Azure 설정이 없어 갱신이 늘 실패하므로 알리지 않는다
  if (process.env.NODE_ENV === 'development') return;
  notifyOnedrive(kind, lines);
}

function reportAuthFailure(reason: string, definitive: boolean): void {
  console.error(`[OneDrive] 인증 실패${definitive ? '' : ' (일시 오류일 수 있음)'}: ${reason}`);
  if (!definitive && ++softFailures < SOFT_FAILURE_THRESHOLD) return;
  if (alertedReason !== null) return;
  alertedReason = reason;
  sendConnectionAlert("연결 끊김", [
    `사유: ${reason}`,
    'ERP 설정 → OneDrive 탭에서 상태를 확인하고 다시 연결해 주세요.',
    '끊긴 동안 만든 인콰이어리·프로젝트·발주는 폴더 없이 저장됩니다.',
  ]);
}

function reportAuthOk(): void {
  softFailures = 0;
  if (alertedReason === null) return;
  alertedReason = null;
  sendConnectionAlert("연결 복구", ['OneDrive 연결이 정상으로 돌아왔습니다.']);
}

function getOAuthConfig() {
  const clientId = process.env.AZURE_CLIENT_ID;
  const clientSecret = process.env.AZURE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('Azure Client ID/Secret이 설정되지 않았습니다.');
  }
  return { clientId, clientSecret };
}

function getRedirectUri(host?: string): string {
  if (host) {
    const proto = host.includes('localhost') ? 'http' : 'https';
    return `${proto}://${host}/api/onedrive/callback`;
  }
  const devDomain = process.env.REPLIT_DEV_DOMAIN;
  const deployDomain = process.env.REPLIT_DEPLOYMENT_URL;
  if (deployDomain) {
    return `${deployDomain}/api/onedrive/callback`;
  }
  if (devDomain) {
    return `https://${devDomain}/api/onedrive/callback`;
  }
  return 'http://localhost:5000/api/onedrive/callback';
}

export function getAuthUrl(host?: string): string {
  const { clientId } = getOAuthConfig();
  const redirectUri = getRedirectUri(host);
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPES,
    response_mode: 'query',
    prompt: 'consent',
  });
  return `${OAUTH_AUTH_URL}?${params.toString()}`;
}

export async function exchangeCodeForTokens(code: string, host?: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; accountName?: string; accountEmail?: string }> {
  const { clientId, clientSecret } = getOAuthConfig();
  const redirectUri = getRedirectUri(host);

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    scope: SCOPES,
  });

  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    const errBody = await res.text();
    console.error('[OneDrive OAuth] 토큰 교환 실패:', errBody);
    throw new Error(`토큰 교환 실패 (HTTP ${res.status})`);
  }

  const data = await res.json();

  const expiresAt = new Date(Date.now() + (data.expires_in || 3600) * 1000);

  let accountName: string | undefined;
  let accountEmail: string | undefined;
  try {
    const me = await graphFetchDirect('/me', data.access_token, { select: 'displayName,mail,userPrincipalName' });
    accountName = me.displayName;
    accountEmail = me.mail || me.userPrincipalName;
  } catch (e) {
    console.warn('[OneDrive] 계정 정보 조회 실패:', (e as Error).message);
  }

  await storage.saveOnedriveToken({
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt,
    accountName,
    accountEmail,
  });

  cachedAccessToken = data.access_token;
  cachedTokenExpiry = expiresAt.getTime();
  reportAuthOk();

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: data.expires_in,
    accountName,
    accountEmail,
  };
}

const NOT_CONNECTED_MESSAGE = 'OneDrive가 연결되지 않았습니다. OneDrive 연결 버튼을 눌러 주세요.';

// 갱신에 실패해도 저장된 토큰은 지우지 않는다. 지우는 것은 사용자가 누르는 "연결 해제"뿐.
// (예전에는 실패 한 번에 토큰을 지워서, Microsoft 쪽 일시 오류나 설정이 다른 PC의 개발 서버가
//  운영 DB의 연결을 끊어 버릴 수 있었다. 진짜로 만료된 토큰이라면 남겨 둬도 재연결 때 덮어써진다.)
async function refreshAccessToken(): Promise<string> {
  const tokenRecord = await storage.getOnedriveToken();
  if (!tokenRecord || !tokenRecord.refreshToken) {
    reportAuthFailure('저장된 연결 정보가 없습니다', true);
    throw new Error(NOT_CONNECTED_MESSAGE);
  }

  let clientId: string, clientSecret: string;
  try {
    ({ clientId, clientSecret } = getOAuthConfig());
  } catch (err: any) {
    reportAuthFailure(err.message, true);
    throw err;
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: tokenRecord.refreshToken,
    grant_type: 'refresh_token',
    scope: SCOPES,
  });

  let res: Response;
  try {
    res = await fetch(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
  } catch (err: any) {
    reportAuthFailure(`Microsoft 로그인 서버에 연결하지 못했습니다 (${err.message})`, false);
    throw new Error('OneDrive 토큰 갱신에 실패했습니다 (네트워크 오류). 잠시 후 다시 시도해 주세요.');
  }

  if (!res.ok) {
    const errBody = await res.text();
    console.error('[OneDrive OAuth] 토큰 갱신 실패:', errBody);
    cachedAccessToken = null;
    cachedTokenExpiry = 0;

    let errJson: any = null;
    try { errJson = JSON.parse(errBody); } catch { /* JSON이 아닌 응답(게이트웨이 오류 등) */ }
    const code: string = errJson?.error || `HTTP ${res.status}`;
    const desc: string = String(errJson?.error_description || '').split(/\r?\n/)[0].slice(0, 200);
    const needsRelogin = ['invalid_grant', 'interaction_required', 'consent_required'].includes(code);
    const appMisconfigured = ['invalid_client', 'unauthorized_client'].includes(code);
    reportAuthFailure(desc ? `${code} — ${desc}` : code, needsRelogin || appMisconfigured);

    if (needsRelogin) {
      throw new Error(`OneDrive 로그인이 만료되었습니다 (${code}). OneDrive를 다시 연결해 주세요.`);
    }
    if (appMisconfigured) {
      throw new Error(`Azure 앱 설정 문제로 OneDrive 토큰을 갱신하지 못했습니다 (${code}). Client ID/Secret(만료 여부)을 확인해 주세요.`);
    }
    throw new Error(`OneDrive 토큰 갱신에 일시적으로 실패했습니다 (${code}). 잠시 후 다시 시도해 주세요.`);
  }

  const data = await res.json();
  const expiresAt = new Date(Date.now() + (data.expires_in || 3600) * 1000);

  await storage.saveOnedriveToken({
    accessToken: data.access_token,
    refreshToken: data.refresh_token || tokenRecord.refreshToken,
    expiresAt,
    accountName: tokenRecord.accountName || undefined,
    accountEmail: tokenRecord.accountEmail || undefined,
  });

  cachedAccessToken = data.access_token;
  cachedTokenExpiry = expiresAt.getTime();

  console.log('[OneDrive] 토큰 자동 갱신 성공');
  return data.access_token;
}

async function getAccessToken(): Promise<string> {
  if (cachedAccessToken && cachedTokenExpiry > Date.now() + 60000) {
    return cachedAccessToken;
  }

  const tokenRecord = await storage.getOnedriveToken();
  if (!tokenRecord) {
    reportAuthFailure('저장된 연결 정보가 없습니다', true);
    throw new Error(NOT_CONNECTED_MESSAGE);
  }

  if (tokenRecord.expiresAt.getTime() > Date.now() + 60000) {
    cachedAccessToken = tokenRecord.accessToken;
    cachedTokenExpiry = tokenRecord.expiresAt.getTime();
    return tokenRecord.accessToken;
  }

  return await refreshAccessToken();
}

export function resetTokenCache() {
  cachedAccessToken = null;
  cachedTokenExpiry = 0;
}

type GraphErrorType = 'token_expired' | 'token_invalid' | 'needs_reauth' | 'needs_consent' | 'client_error' | 'transient' | 'unknown';

function classifyGraphError(statusCode: number, errorBody: any): { type: GraphErrorType; code: string; message: string; needsReconnect: boolean } {
  const message = errorBody?.error?.message || errorBody?.message || String(errorBody);
  const code = errorBody?.error?.code || errorBody?.code || statusCode.toString();
  const fullText = `${code} ${message}`.toLowerCase();

  if (fullText.includes('invalid_grant')) {
    return { type: 'needs_reauth', code, message, needsReconnect: true };
  }
  if (fullText.includes('interaction_required') || fullText.includes('consent_required')) {
    return { type: 'needs_consent', code, message, needsReconnect: true };
  }
  if (fullText.includes('invalid_client') || fullText.includes('unauthorized_client')) {
    return { type: 'client_error', code, message, needsReconnect: true };
  }
  if (fullText.includes('aadsts')) {
    return { type: 'needs_reauth', code, message, needsReconnect: true };
  }
  if (statusCode === 401 || fullText.includes('invalidauthenticationtoken') || fullText.includes('unauthorized')) {
    return { type: 'token_invalid', code, message, needsReconnect: false };
  }
  if (fullText.includes('expired') || fullText.includes('token has expired')) {
    return { type: 'token_expired', code, message, needsReconnect: false };
  }
  if (statusCode === 429 || statusCode === 503 || fullText.includes('throttl') || fullText.includes('service unavailable')) {
    return { type: 'transient', code, message, needsReconnect: false };
  }

  return { type: 'unknown', code, message, needsReconnect: false };
}

async function graphFetchDirect(path: string, token: string, options?: {
  method?: string;
  body?: any;
  select?: string;
}): Promise<any> {
  const method = options?.method || 'GET';
  // 목록 다음 페이지(@odata.nextLink)는 전체 주소로 온다
  let url = path.startsWith('https://') ? path : `${GRAPH_BASE}${path}`;

  if (options?.select) {
    const separator = url.includes('?') ? '&' : '?';
    url += `${separator}$select=${options.select}`;
  }

  const headers: Record<string, string> = {
    'Authorization': `Bearer ${token}`,
  };

  let body: any = undefined;
  if (options?.body !== undefined) {
    if (Buffer.isBuffer(options.body)) {
      headers['Content-Type'] = 'application/octet-stream';
      body = options.body;
    } else if (typeof options.body === 'object') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    } else {
      body = options.body;
    }
  }

  const res = await fetch(url, { method, headers, body });

  if (!res.ok) {
    let errorBody: any;
    try {
      errorBody = await res.json();
    } catch {
      errorBody = { message: `HTTP ${res.status} ${res.statusText}` };
    }
    const classified = classifyGraphError(res.status, errorBody);
    const err: any = new Error(classified.message);
    err.statusCode = res.status;
    err.graphError = classified;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return res.json();
  }

  return Buffer.from(await res.arrayBuffer());
}

async function graphCallWithRetry<T>(
  operationFactory: (token: string) => Promise<T>,
  operationName: string
): Promise<T> {
  const token = await getAccessToken();
  try {
    const result = await operationFactory(token);
    reportAuthOk();
    return result;
  } catch (firstErr: any) {
    const classified = firstErr.graphError || classifyGraphError(firstErr.statusCode || 0, firstErr);
    console.warn(`[OneDrive] ${operationName} 실패 (1차): type=${classified.type}, code=${classified.code}`);

    if (classified.needsReconnect) {
      reportAuthFailure(`${classified.code} — ${classified.message}`, true);
      throw new Error(`OneDrive 재연결 필요 (${classified.type}): ${classified.message}`);
    }

    if (classified.type === 'transient') {
      await new Promise(r => setTimeout(r, 1000));
      return await operationFactory(token);
    }

    if (classified.type === 'token_expired' || classified.type === 'token_invalid') {
      console.log(`[OneDrive] 토큰 문제로 갱신 후 재시도 (${classified.type})`);
      resetTokenCache();
      // 갱신이 실패하면 사유가 담긴 오류가 그대로 올라간다. 저장된 토큰은 지우지 않는다.
      const freshToken = await refreshAccessToken();
      try {
        const result = await operationFactory(freshToken);
        reportAuthOk();
        return result;
      } catch (retryErr: any) {
        if (retryErr.statusCode === 401) {
          reportAuthFailure(`방금 갱신한 토큰도 거부되었습니다 (${retryErr.message})`, false);
        }
        throw retryErr;
      }
    }

    throw firstErr;
  }
}

// 폴더 하위 목록 전체를 가져온다. Graph는 한 번에 200개까지만 주므로 @odata.nextLink를 끝까지 따라간다.
// (첫 페이지만 읽으면 폴더가 200개를 넘는 순간 뒤쪽 폴더가 "없는 것"으로 보인다)
async function listAllChildren(apiPath: string, select: string, operationName: string): Promise<any[]> {
  const items: any[] = [];
  let page: any = await graphCallWithRetry(
    (token) => graphFetchDirect(apiPath, token, { select }),
    operationName
  );
  for (;;) {
    items.push(...(page.value || []));
    const next: string | undefined = page['@odata.nextLink'];
    if (!next) break;
    // 토큰을 실어 보내므로 Graph 주소가 아니면 따라가지 않는다
    if (!next.startsWith('https://graph.microsoft.com/')) {
      throw new Error(`OneDrive 목록의 다음 페이지 주소가 올바르지 않습니다 (${operationName})`);
    }
    page = await graphCallWithRetry((token) => graphFetchDirect(next, token), operationName);
  }
  return items;
}

function safeAuthUrl(host?: string): string | undefined {
  try {
    return getAuthUrl(host);
  } catch {
    return undefined; // Azure 설정이 없는 환경(로컬)
  }
}

export async function checkConnectionStatus(host?: string): Promise<{
  connected: boolean;
  message: string;
  expiresAt?: string;
  accountInfo?: string;
  errorType?: string;
  authUrl?: string;
}> {
  try {
    const tokenRecord = await storage.getOnedriveToken();
    if (!tokenRecord) {
      reportAuthFailure('저장된 연결 정보가 없습니다', true);
      return {
        connected: false,
        message: 'OneDrive가 연결되지 않았습니다.',
        errorType: 'not_configured',
        authUrl: safeAuthUrl(host),
      };
    }

    const me = await graphCallWithRetry(
      (token) => graphFetchDirect('/me', token, { select: 'displayName,mail,userPrincipalName' }),
      'checkConnectionStatus'
    );

    return {
      connected: true,
      message: `OneDrive 연결됨 (${me.displayName || me.mail || '계정 확인됨'})`,
      expiresAt: tokenRecord.expiresAt.toISOString(),
      accountInfo: me.displayName || me.mail,
    };
  } catch (err: any) {
    console.error('[OneDrive] checkConnectionStatus 실패:', err.message);
    return {
      connected: false,
      message: err.message || 'OneDrive 연결 확인 실패',
      errorType: 'exception',
      authUrl: safeAuthUrl(host),
    };
  }
}

export interface OneDriveFolder {
  id: string;
  name: string;
  webUrl: string;
  createdDateTime?: string;
}

export interface OneDriveFile {
  id: string;
  name: string;
  webUrl: string;
  size: number;
  mimeType?: string;
}

export async function listRootSalesFolder(): Promise<OneDriveFolder[]> {
  const children = await listAllChildren('/me/drive/root:/1.영업:/children', 'id,name,webUrl,folder,createdDateTime', 'listRootSalesFolder');

  return children
    .filter((item: any) => item.folder)
    .map((item: any) => ({
      id: item.id,
      name: item.name,
      webUrl: item.webUrl,
      createdDateTime: item.createdDateTime,
    }));
}

export async function listYearFolders(yearFolderName: string): Promise<OneDriveFolder[]> {
  const children = await listAllChildren(`/me/drive/root:/1.영업/${yearFolderName}:/children`, 'id,name,webUrl,folder,createdDateTime', 'listYearFolders');

  return children
    .filter((item: any) => item.folder)
    .map((item: any) => ({
      id: item.id,
      name: item.name,
      webUrl: item.webUrl,
      createdDateTime: item.createdDateTime,
    }));
}

// 1.영업 아래 경로(예: "해외영업/2026")를 한 단계씩 만든다. 이미 있으면 그대로 둔다.
async function ensureSalesFolderPath(relPath: string): Promise<void> {
  let parent = '';
  for (const name of relPath.split('/').filter(Boolean)) {
    try {
      await graphCallWithRetry(
        (token) => graphFetchDirect(`/me/drive/root:/1.영업${parent}:/children`, token, {
          method: 'POST',
          body: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
        }),
        'ensureSalesFolderPath'
      );
    } catch (err: any) {
      if (err.statusCode !== 409) throw err;
    }
    parent += `/${name}`;
  }
}

// OneDrive가 거부하는 문자(" * : < > ? / \ |)와 끝의 마침표·공백을 정리해 폴더 이름으로 쓸 수 있게 한다.
// 품명에 흔한 화살표(->, <-)는 뜻이 남도록 →, ←로 바꾼다.
export function safeFolderName(name: string): string {
  return name
    .replace(/->/g, '→')
    .replace(/<-/g, '←')
    .replace(/[\/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[.\s]+$/, '')
    .trim();
}

export async function createInquiryFolder(yearFolderName: string, folderName: string): Promise<OneDriveFolder> {
  const create = () => graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/root:/1.영업/${yearFolderName}:/children`, token, {
      method: 'POST',
      body: {
        name: folderName,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      },
    }),
    'createInquiryFolder'
  );

  let result: any;
  try {
    result = await create();
  } catch (err: any) {
    // 연도 폴더가 아직 없으면(새해 첫 해외 건 등) 만들고 다시 시도
    if (err.statusCode !== 404) throw err;
    await ensureSalesFolderPath(yearFolderName);
    result = await create();
  }

  return {
    id: result.id,
    name: result.name,
    webUrl: result.webUrl,
  };
}

export async function listFolderFiles(folderId: string): Promise<OneDriveFile[]> {
  const children = await listAllChildren(`/me/drive/items/${folderId}/children`, 'id,name,webUrl,size,file', 'listFolderFiles');

  return children
    .filter((item: any) => item.file)
    .map((item: any) => ({
      id: item.id,
      name: item.name,
      webUrl: item.webUrl,
      size: item.size,
      mimeType: item.file?.mimeType,
    }));
}

export async function createShareLink(itemId: string): Promise<string> {
  try {
    const result = await graphCallWithRetry(
      (token) => graphFetchDirect(`/me/drive/items/${itemId}/createLink`, token, {
        method: 'POST',
        body: { type: 'view', scope: 'organization' },
      }),
      'createShareLink'
    );
    if (result?.link?.webUrl) return result.link.webUrl;
  } catch {
  }
  const result = await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/items/${itemId}/createLink`, token, {
      method: 'POST',
      body: { type: 'view', scope: 'anonymous' },
    }),
    'createShareLink'
  );
  return result?.link?.webUrl || '';
}

export async function downloadFile(itemId: string): Promise<Buffer> {
  const buffer = await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/items/${itemId}/content`, token),
    'downloadFile'
  );
  return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
}

export async function readInfoJson(folderId: string): Promise<Record<string, any> | null> {
  try {
    const children = await listAllChildren(`/me/drive/items/${folderId}/children`, 'id,name,file', 'readInfoJson.list');

    const infoFile = children.find(
      (item: any) => item.file && item.name === '_info.json'
    );
    if (!infoFile) return null;

    const buffer = await graphCallWithRetry(
      (token) => graphFetchDirect(`/me/drive/items/${infoFile.id}/content`, token),
      'readInfoJson.download'
    );

    const content = (Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)).toString('utf-8');
    return JSON.parse(content);
  } catch (err) {
    console.warn(`Failed to read _info.json from folder ${folderId}:`, (err as Error).message);
    return null;
  }
}

export async function writeInfoJson(folderId: string, data: Record<string, any>): Promise<void> {
  const content = JSON.stringify(data, null, 2);
  const folderItem = await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/items/${folderId}`, token, { select: 'parentReference,name' }),
    'writeInfoJson.getFolder'
  );
  const driveId = folderItem.parentReference?.driveId;

  const uploadPath = driveId
    ? `/drives/${driveId}/items/${folderId}:/_info.json:/content`
    : `/me/drive/items/${folderId}:/_info.json:/content`;

  await graphCallWithRetry(
    (token) => graphFetchDirect(uploadPath, token, { method: 'PUT', body: Buffer.from(content, 'utf-8') }),
    'writeInfoJson.put'
  );
}

export async function uploadFileToFolder(folderId: string, fileName: string, content: Buffer): Promise<void> {
  const folderItem = await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/items/${folderId}`, token, { select: 'parentReference,name' }),
    'uploadFileToFolder.getFolder'
  );
  const driveId = folderItem.parentReference?.driveId;
  const encodedName = encodeURIComponent(fileName);

  const uploadPath = driveId
    ? `/drives/${driveId}/items/${folderId}:/${encodedName}:/content`
    : `/me/drive/items/${folderId}:/${encodedName}:/content`;

  await graphCallWithRetry(
    (token) => graphFetchDirect(uploadPath, token, { method: 'PUT', body: content }),
    'uploadFileToFolder.put'
  );
}

// 폴더 안의 하위 폴더를 이름으로 찾고, 없으면 만든다(프로젝트 폴더 이름이 바뀌어도 ID로 찾아간다).
export async function ensureChildFolder(parentId: string, name: string): Promise<string> {
  const find = async () =>
    (await listAllChildren(`/me/drive/items/${parentId}/children`, 'id,name,folder', 'ensureChildFolder.list'))
      .find((x: any) => x.folder && x.name === name)?.id as string | undefined;
  const existing = await find();
  if (existing) return existing;
  try {
    const created = await graphCallWithRetry(
      (token) => graphFetchDirect(`/me/drive/items/${parentId}/children`, token, {
        method: 'POST',
        body: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
      }),
      'ensureChildFolder.create'
    );
    return created.id;
  } catch (err: any) {
    // 그 사이 다른 요청이 만들었으면 다시 찾는다
    const again = err.statusCode === 409 ? await find() : undefined;
    if (again) return again;
    throw err;
  }
}

// 같은 이름 파일이 있으면 덮어쓰지 않고 새 이름(… 1.pdf)으로 올린다.
export async function uploadNewFile(folderId: string, fileName: string, content: Buffer): Promise<{ name: string; webUrl: string | null }> {
  const item = await graphCallWithRetry(
    (token) => graphFetchDirect(
      `/me/drive/items/${folderId}:/${encodeURIComponent(fileName)}:/content?@microsoft.graph.conflictBehavior=rename`,
      token,
      { method: 'PUT', body: content }
    ),
    'uploadNewFile.put'
  );
  return { name: item?.name || fileName, webUrl: item?.webUrl || null };
}

export async function listFilesByPath(path: string): Promise<OneDriveFile[]> {
  const encodedPath = encodeURIComponent(path).replace(/%2F/g, '/');
  const children = await listAllChildren(`/me/drive/root:/${encodedPath}:/children`, 'id,name,webUrl,size,file', 'listFilesByPath');

  return children
    .filter((item: any) => item.file)
    .map((item: any) => ({
      id: item.id,
      name: item.name,
      webUrl: item.webUrl,
      size: item.size,
      mimeType: item.file?.mimeType,
    }));
}

export async function listFoldersByPath(path: string): Promise<OneDriveFolder[]> {
  const encodedPath = encodeURIComponent(path).replace(/%2F/g, '/');
  const children = await listAllChildren(`/me/drive/root:/${encodedPath}:/children`, 'id,name,webUrl,folder,createdDateTime', 'listFoldersByPath');

  return children
    .filter((item: any) => item.folder)
    .map((item: any) => ({
      id: item.id,
      name: item.name,
      webUrl: item.webUrl,
      createdDateTime: item.createdDateTime,
    }));
}

export async function getFolderMetadata(folderId: string): Promise<{ createdDateTime?: string }> {
  const result = await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/items/${folderId}`, token, { select: 'id,createdDateTime' }),
    'getFolderMetadata'
  );
  return { createdDateTime: result.createdDateTime };
}

export async function getFolderWebUrl(folderId: string): Promise<string> {
  const result = await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/items/${folderId}`, token, { select: 'id,webUrl' }),
    'getFolderWebUrl'
  );
  return result.webUrl || '';
}

export async function uploadFileByPath(path: string, content: Buffer): Promise<void> {
  const encodedPath = encodeURIComponent(path).replace(/%2F/g, '/');
  await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/root:/${encodedPath}:/content`, token, {
      method: 'PUT',
      body: content,
    }),
    'uploadFileByPath'
  );
}

export async function downloadFileByPath(path: string): Promise<Buffer> {
  const encodedPath = encodeURIComponent(path).replace(/%2F/g, '/');
  const buffer = await graphCallWithRetry(
    (token) => graphFetchDirect(`/me/drive/root:/${encodedPath}:/content`, token),
    'downloadFileByPath'
  );
  return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
}

export async function findFileInFolder(folderNames: string[], fileName: string): Promise<Buffer> {
  const token = await getAccessToken();

  let currentFolderId: string | null = null;

  for (const folderName of folderNames) {
    const navPath = currentFolderId
      ? `/me/drive/items/${currentFolderId}/children`
      : '/me/drive/root/children';
    const result = await graphFetchDirect(navPath, token, { select: 'id,name,folder' });

    const folder = (result.value || []).find(
      (item: any) => item.folder && item.name === folderName
    );

    if (!folder) {
      const available = (result.value || [])
        .filter((item: any) => item.folder)
        .map((item: any) => item.name);
      throw new Error(`폴더 '${folderName}'을 찾을 수 없습니다. 사용 가능한 폴더: ${available.join(', ')}`);
    }
    currentFolderId = folder.id;
  }

  const filesResult = await graphFetchDirect(`/me/drive/items/${currentFolderId}/children`, token, { select: 'id,name,file' });

  const file = (filesResult.value || []).find(
    (item: any) => item.file && item.name === fileName
  );

  if (!file) {
    const available = (filesResult.value || [])
      .filter((item: any) => item.file)
      .map((item: any) => item.name);
    throw new Error(`파일 '${fileName}'을 찾을 수 없습니다. 사용 가능한 파일: ${available.join(', ')}`);
  }

  const buffer = await graphFetchDirect(`/me/drive/items/${file.id}/content`, token);
  return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
}

export function parseInquiryFolderName(folderName: string, year: number): {
  inquiryNumber: string;
  customerName: string;
  productInfo: string;
} | null {
  const parts = folderName.split('_');

  if (year >= 2023) {
    if (parts.length < 2) return null;
    const inquiryNumber = parts[0].trim();
    const customerName = parts[1].trim();
    const productInfo = parts.slice(2).join('_').trim();
    if (!inquiryNumber || !customerName) return null;
    return { inquiryNumber, customerName, productInfo };
  }

  if (year >= 2021) {
    if (parts.length >= 2) {
      const inquiryNumber = parts[0].trim();
      const customerName = parts[1].replace(/\(.*\)$/, '').trim();
      const productInfo = parts.slice(2).join('_').trim();
      if (!inquiryNumber || !customerName) return null;
      return { inquiryNumber, customerName, productInfo };
    }
    return null;
  }

  if (parts.length >= 2) {
    const first = parts[0].trim();
    const customerName = parts[1].replace(/\(.*\)$/, '').trim();
    const productInfo = parts.slice(2).join('_').trim();
    if (!customerName) return null;
    const inquiryNumber = first;
    return { inquiryNumber, customerName, productInfo };
  }

  return null;
}

export async function ensureFolderByPath(folderPath: string): Promise<string> {
  const segments = folderPath.split('/').filter(Boolean);
  let parentPath = '';
  let folderId = '';

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const currentPath = parentPath ? `${parentPath}/${segment}` : segment;
    const encodedPath = encodeURIComponent(currentPath).replace(/%2F/g, '/');

    try {
      const item = await graphCallWithRetry(
        (token) => graphFetchDirect(`/me/drive/root:/${encodedPath}`, token, { select: 'id,name' }),
        'ensureFolderByPath.check'
      );
      folderId = item.id;
    } catch (err: any) {
      if (err.statusCode === 404) {
        const parentEnc = parentPath
          ? encodeURIComponent(parentPath).replace(/%2F/g, '/')
          : '';
        const parentApiPath = parentEnc
          ? `/me/drive/root:/${parentEnc}:/children`
          : '/me/drive/root/children';
        let created: any;
        try {
          created = await graphCallWithRetry(
            (token) => graphFetchDirect(parentApiPath, token, {
              method: 'POST',
              body: { name: segment, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
            }),
            'ensureFolderByPath.create'
          );
        } catch (createErr: any) {
          if (createErr.statusCode === 409) {
            const retryItem = await graphCallWithRetry(
              (token) => graphFetchDirect(`/me/drive/root:/${encodedPath}`, token, { select: 'id,name' }),
              'ensureFolderByPath.retryCheck'
            );
            created = retryItem;
          } else {
            throw createErr;
          }
        }
        folderId = created.id;
      } else {
        throw err;
      }
    }
    parentPath = currentPath;
  }

  return folderId;
}

export async function uploadFileToFolderByPath(folderPath: string, fileName: string, content: Buffer): Promise<void> {
  const folderId = await ensureFolderByPath(folderPath);
  await uploadFileToFolder(folderId, fileName, content);
}
