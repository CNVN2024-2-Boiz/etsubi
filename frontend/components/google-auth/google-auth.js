/** Luồng Google trên Login và Register, dùng lại cách lưu JWT của Etsubi. */
import { beginGoogle, exchangeGoogle } from '/services/api/auth.js';
import { safeRedirect, startSession } from '/utils/auth.js';
import { qs } from '/utils/dom.js';
import { t } from '/utils/i18n.js';
import { routes } from '/utils/routes.js';

const FLOW_KEY = 'etsubi_google_flow';

/** Mã URL an toàn cho dữ liệu ngẫu nhiên và SHA-256 của tab đăng nhập. */
function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

/** Gắn nút Google và xử lý kết quả khi máy chủ đưa trình duyệt trở về Login. */
export function mountGoogleAuth({ register }) {
  const button = qs('[data-google-auth]');
  const note = qs('[data-google-note]');
  if (!button || !note) return;

  /** Hiện lỗi trong khu vực dành riêng cho Google. */
  function show(error) {
    if (error?.status === 503) {
      note.textContent = t('Google chưa được cấu hình trên máy chủ này.');
    } else if (error?.data?.code === 'consent_required') {
      note.replaceChildren(t('Để tạo tài khoản Google mới, hãy chọn cả hai ô đồng ý trên trang đăng ký.'), ' ');
      const link = document.createElement('a');
      link.href = routes.register;
      link.textContent = t('Đăng ký');
      note.append(link);
    } else if (error?.data?.code === 'email_not_verified') {
      note.textContent = t('Kiểm tra hộp thư để xác nhận địa chỉ email trước khi đăng nhập.');
    } else if (error?.data?.code === 'email_taken') {
      note.textContent = t('Email này đã có tài khoản Etsubi. Hãy đăng nhập bằng phương thức cũ.');
    } else {
      note.textContent = t('Không thể đăng nhập bằng Google. Vui lòng thử lại.');
    }
    note.hidden = false;
  }

  // Chỉ yêu cầu đăng ký tài khoản mới khi hai ô đồng ý của Etsubi đã được chọn.
  button.addEventListener('click', async () => {
    const consent = {
      accept_terms: register && Boolean(qs('#terms')?.checked),
      accept_privacy: register && Boolean(qs('#privacy')?.checked),
    };
    if (register && (!consent.accept_terms || !consent.accept_privacy)) {
      show({ data: { code: 'consent_required' } });
      return;
    }
    button.disabled = true;
    try {
      const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const result = await beginGoogle(base64Url(new Uint8Array(digest)), consent);
      const destination = new URL(result.authorization_url);
      if (destination.origin !== 'https://accounts.google.com') throw new Error('Invalid Google origin');
      const redirect = new URLSearchParams(location.search).get('redirect');
      sessionStorage.setItem(FLOW_KEY, JSON.stringify({
        state: result.state, verifier, remember: !register && Boolean(qs('#remember')?.checked),
        target: register ? routes.registerAdvanced : safeRedirect(redirect, routes.home),
      }));
      location.assign(destination.href);
    } catch (error) {
      show(error);
      button.disabled = false;
    }
  });

  // Xoá fragment ngay rồi chỉ đổi phiên khi state và khoá khớp với chính tab này.
  const params = new URLSearchParams(location.hash.slice(1));
  if (register || (!params.has('google_state') && !params.has('google_error'))) return;
  history.replaceState(null, '', location.pathname + location.search);
  button.disabled = true;
  Promise.resolve().then(async () => {
    const flow = JSON.parse(sessionStorage.getItem(FLOW_KEY) || 'null');
    sessionStorage.removeItem(FLOW_KEY);
    if (!flow || flow.state !== params.get('google_state')) throw new Error('Invalid Google response');
    const result = await exchangeGoogle(flow.state, flow.verifier);
    if (!result?.token) throw new Error('Missing session');
    await startSession(result.token, { remember: flow.remember });
    location.assign(safeRedirect(flow.target, routes.home));
  }).catch(show).finally(() => { button.disabled = false; });
}
