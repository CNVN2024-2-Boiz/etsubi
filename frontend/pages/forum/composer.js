/** Trình soạn Diễn đàn sở hữu bản nháp, chủ đề, ảnh, địa điểm và dialog. */
import { getAuthorLabel } from '/services/api/posts.js';
import { createTagChip } from '/components/tag-chip/tag-chip.js';
import { createRichEditor } from '/components/rich-editor/rich-editor.js';
import { createPlaceChip } from '/components/rich-editor/place-chip.js';
import { openImageDialog } from '/components/rich-editor/image-dialog.js';
import { pickPlace } from '/components/place-picker/place-picker.js';
import { validateRichBytes } from '/utils/rich-text.js';
import { createPost } from '/services/api/posts.js';
import { requireAuth } from '/utils/auth.js';
import { el, qs } from '/utils/dom.js';
import { initials } from '/utils/format.js';
import { toVietnameseMessage } from '/utils/errors.js';
import { routes, withRedirect } from '/utils/routes.js';
import { currentLocale, t } from '/utils/i18n.js';

/** Gắn form đang có trên trang và báo cho bảng tin sau khi đăng thành công. */
export function createComposer({ initialUser, onPublished }) {
  const compose = qs('[data-compose]');
  // Giữ một form duy nhất và neo gốc để bản nháp, ID cùng các listener không bị nhân đôi trong dialog.
  const composeSlot = qs('[data-compose-slot]');
  const composeFab = qs('[data-compose-fab]');
  const composeDialog = qs('[data-compose-dialog]');
  let composeObserver = null;
  let composeMuted = false;
  let composeAboveViewport = false;

  let user = initialUser;
  let tags = [];
  let selectedTags = new Set();

  // Editor và media thuộc cùng một form, vì vậy chuyển vào dialog không làm mất nháp.
  let composePlace = null;
  let composeSending = false;
  const composeEditor = createRichEditor({ label: t('Nội dung bài viết'), onChange: () => {
    // Người viết đã sửa nội dung, bỏ dấu lỗi cũ nhưng vẫn tính lại trạng thái nút Đăng.
    composeEditor.area.removeAttribute('aria-invalid');
    syncComposeSubmit();
  } });
  composeEditor.area.setAttribute('aria-describedby', 'compose-hint');
  qs('[data-compose-editor]').append(composeEditor.root);

  /* ===== Ô viết bài ===== */

  /** Chỉ đổi hidden, không hiệu ứng; nút nổi không cạnh tranh với ô gốc, dialog hoặc trạng thái tạm khoá viết. */
  function syncComposeFab() {
    composeFab.hidden = !composeAboveViewport || composeDialog.open || composeMuted;
  }

  /** Quan sát neo gốc với mép trên trừ header sticky để phân biệt khuất phía trên với chưa tới ở phía dưới. */
  function observeComposeSlot() {
    const header = qs('[data-component="header"]');
    const headerPosition = getComputedStyle(header).position;
    const headerHeight = ['sticky', 'fixed'].includes(headerPosition) ? header.getBoundingClientRect().height : 0;
    composeObserver?.disconnect();
    composeAboveViewport = composeSlot.getBoundingClientRect().bottom < headerHeight;
    syncComposeFab();
    // Dùng rootBounds thay vì số đo cũ để kiểm tra đúng mép nhìn thấy trong callback của observer.
    composeObserver = new IntersectionObserver(([entry]) => {
      composeAboveViewport = !entry.isIntersecting && entry.boundingClientRect.bottom < (entry.rootBounds?.top ?? headerHeight);
      syncComposeFab();
    }, { rootMargin: '-' + headerHeight + 'px 0px 0px 0px', threshold: 0 });
    composeObserver.observe(composeSlot);
  }

  /** Di chuyển form thật để giữ bản nháp và công cụ; giữ chiều cao neo để bảng tin không nhảy khi mở dialog. */
  function openComposeDialog() {
    if (composeMuted || composeDialog.open) {
      return;
    }
    if (!user) {
      goToLogin();
      return;
    }
    composeSlot.style.setProperty('--compose-slot-height', composeSlot.getBoundingClientRect().height + 'px');
    composeSlot.classList.add('is-holding');
    compose.classList.add('is-in-dialog');
    composeDialog.append(compose);
    // showModal ghi nhớ nút mở trước khi hidden để việc mở không kéo trang tới form gốc.
    composeDialog.showModal();
    syncComposeFab();
    openCompose();
    composeEditor.focus();
  }

  /** Đóng bằng nút, Huỷ hoặc sau khi đăng; Escape cũng đi qua sự kiện close để trả cùng form về đúng neo. */
  function closeComposeDialog() {
    if (composeDialog.open) {
      composeDialog.close();
    }
    // Trả form ngay, không chờ sự kiện close (có trình duyệt phát trễ khi tab không vẽ); close vẫn là dự phòng.
    restoreCompose();
  }

  /** Trả form về chỗ cũ, giữ bản nháp khi đóng bằng Escape/Đóng và trả focus mà không cuộn tới đầu trang. */
  function restoreCompose() {
    // Gọi được nhiều lần: nếu form đã nằm ở neo gốc thì không làm gì, tránh focus hai lần.
    if (compose.parentElement === composeSlot) {
      return;
    }
    composeSlot.append(compose);
    compose.classList.remove('is-in-dialog');
    composeSlot.classList.remove('is-holding');
    composeSlot.style.removeProperty('--compose-slot-height');
    observeComposeSlot();
    const focusTarget = composeFab.hidden ? qs('[data-feed-tab][aria-selected="true"]') : composeFab;
    focusTarget.focus({ preventScroll: true });
  }

  /** Hiện thông báo dưới ô viết bài; kind là '', 'error' hoặc 'success'. */
  function setComposeStatus(content, kind = '') {
    const status = qs('[data-compose-status]');
    status.classList.toggle('is-error', kind === 'error');
    status.classList.toggle('is-success', kind === 'success');
    status.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    status.replaceChildren(...[].concat(content));
  }

  /** Avatar và lời mời theo người đang đăng nhập (Figma: "Mạnh Phú ơi, bạn đang nghĩ gì?"). */
  function renderComposeIdentity() {
    const avatar = qs('[data-compose-avatar]');
    const title = qs('[data-compose-title]');
    title.readOnly = !user;
    if (!user) {
      avatar.className = 'forum-compose__avatar forum-compose__avatar--placeholder';
      avatar.replaceChildren();
    } else {
      avatar.className = 'forum-compose__avatar';
      avatar.replaceChildren(initials(user.displayname || user.username));
      if (user.avatarUrl) {
        const image = el('img', { src: user.avatarUrl, alt: getAuthorLabel(user) });
        // Ảnh hỏng quay về tên viết tắt thật, không để biểu tượng ảnh lỗi.
        image.addEventListener('error', () => avatar.replaceChildren(initials(user.displayname || user.username)), { once: true });
        avatar.replaceChildren(image);
      }
    }
    title.placeholder = compose.classList.contains('is-open') ? t('Tiêu đề bài viết')
      : user ? t('{name} ơi, bạn đang nghĩ gì?', { name: getAuthorLabel(user) }) : t('Đăng nhập để chia sẻ…');
  }

  /** Dựng chip Chủ đề theo Figma 394:3090 / 397:3355 từ danh mục GET /tags, không hiện số bài. */
  function renderComposeTags() {
    const box = qs('[data-compose-tags]');
    if (!tags.length) {
      box.replaceChildren(el('p', { className: 'field__hint' }, t('Chưa tải được danh sách chủ đề.')));
      return;
    }
    box.replaceChildren(...tags.map(tag => {
      // Nút thật hỗ trợ chuột, Space và Enter; aria-pressed diễn đạt từng lựa chọn độc lập.
      return createTagChip({
        name: tag.name,
        state: selectedTags.has(tag.id) ? 'selected' : 'default',
        onClick: event => {
          // Cập nhật ngay nút đang dùng để giữ focus bàn phím và mã tag gửi qua createPost.
          if (selectedTags.has(tag.id)) selectedTags.delete(tag.id);
          else selectedTags.add(tag.id);
          const selected = selectedTags.has(tag.id);
          const updated = createTagChip({ name: tag.name, state: selected ? 'selected' : 'default' });
          const button = event.currentTarget;
          button.className = updated.className;
          button.setAttribute('aria-pressed', String(selected));
          button.replaceChildren(...updated.childNodes);
        },
      });
    }));
  }

  /** Nút Đăng chỉ bật khi đã có cả tiêu đề và nội dung (backend bắt buộc tiêu đề). */
  function syncComposeSubmit() {
    const title = qs('[data-compose-title]').value.trim();
    qs('[data-compose-submit]').disabled = composeSending || composeMuted || !title || composeEditor.isEmpty();
  }

  /** Chưa đăng nhập mà bấm vào ô viết: sang trang đăng nhập, xong quay lại với ô viết mở sẵn (?compose=1). */
  function goToLogin() {
    location.assign(withRedirect(routes.login, routes.newPost));
  }

  /** Ô nội dung nhận focus: mở rộng ô viết (chỉ khi đã đăng nhập, để phím Tab không gây chuyển trang). */
  function openCompose() {
    if (!user || composeMuted || compose.classList.contains('is-open')) {
      return;
    }
    compose.classList.add('is-open');
    qs('[data-compose-extra]').hidden = false;
    qs('[data-compose-cancel]').hidden = false;
    renderComposeIdentity();
    renderComposeTags();
  }

  /** Thu gọn và xoá bản nháp (nút Huỷ hoặc sau khi đăng thành công). */
  function resetCompose() {
    compose.reset();
    composeEditor.clear();
    composePlace = null;
    renderComposePlace();
    selectedTags = new Set();
    renderComposeTags();
    compose.classList.remove('is-open');
    qs('[data-compose-extra]').hidden = true;
    qs('[data-compose-cancel]').hidden = true;
    qs('[data-compose-title]').removeAttribute('aria-invalid');
    composeEditor.area.removeAttribute('aria-invalid');
    renderComposeIdentity();
    syncComposeSubmit();
  }

  /** Vẽ chip địa điểm và phản ánh trạng thái Bản đồ cho người dùng bàn phím. */
  function renderComposePlace() {
    qs('[data-compose-place]').replaceChildren(...(composePlace ? [createPlaceChip(composePlace, () => {
      composePlace = null;
      renderComposePlace();
    })] : []));
    qs('[data-compose-tool="place"]').setAttribute('aria-pressed', String(Boolean(composePlace)));
  }

  /** Ảnh chèn bằng link tại caret; Bản đồ dùng dialog chung và giữ nháp khi Huỷ. */
  async function handleComposeTool(event) {
    const tool = event.target.closest('[data-compose-tool]')?.dataset.composeTool;
    if (!tool || composeMuted || composeSending) return;
    if (!user) { goToLogin(); return; }
    openCompose();
    if (tool === 'image') {
      composeEditor.rememberSelection();
      const image = await openImageDialog();
      if (image) composeEditor.insertImage(image);
    }
    if (tool === 'place') {
      const place = await pickPlace(composePlace);
      if (place) { composePlace = place; renderComposePlace(); }
    }
  }

  /** Nháp hoàn toàn trống mới được tự thu gọn, không bỏ nội dung khi bấm bên ngoài. */
  function collapseEmptyCompose(event) {
    if (composeDialog.open || document.querySelector('[data-place-picker], [data-image-dialog]') || !compose.classList.contains('is-open')) return;
    if (event.type === 'keydown' && event.key !== 'Escape') return;
    if (event.type === 'pointerdown' && compose.contains(event.target)) return;
    if (!qs('[data-compose-title]').value.trim() && composeEditor.isEmpty() && !composePlace && !selectedTags.size) resetCompose();
  }

  /** Đăng bài: tạo bài, gắn từng tag đã chọn, thu gọn ô viết và tải lại tab Mới nhất. */
  async function submitCompose(event) {
    event.preventDefault();
    const titleInput = qs('[data-compose-title]');
    const title = titleInput.value.trim();
    const content = composeEditor.getHtml();
    if (composeMuted || composeSending || !title || composeEditor.isEmpty() || !await requireAuth()) {
      return;
    }
    const titleError = validateRichBytes(title, 255, t('Tiêu đề'));
    const validation = titleError || validateRichBytes(content, 100000);
    if (validation) {
      (titleError ? titleInput : composeEditor.area).setAttribute('aria-invalid', 'true');
      setComposeStatus(validation, 'error'); return;
    }
    composeSending = true;
    const button = qs('[data-compose-submit]');
    compose.inert = true;
    button.disabled = true;
    button.classList.add('is-loading');
    button.textContent = t('Đang đăng…');
    setComposeStatus(t('Đang đăng bài…'));
    try {
      // Service gắn từng tag rồi báo người theo dõi, trang chỉ hiển thị kết quả và lỗi tag nếu có.
      const post = await createPost({ title, content, ...(composePlace ? { latitude: composePlace.latitude, longitude: composePlace.longitude } : {}) }, { tagIds: [...selectedTags] });
      const failedTags = post.failedTagIds.length;
      resetCompose();
      setComposeStatus([t('Đã đăng bài.'), ' ', el('a', { href: routes.post(post.id) }, t('Xem bài')),
        failedTags ? ' ' + t('({count} chủ đề chưa gắn được.)', { count: failedTags }) : ''], 'success');
      // Chỉ thành công mới đóng dialog; khi lỗi, vùng trạng thái và bản nháp vẫn nằm trước người viết.
      closeComposeDialog();
      // Bài mới nằm ở tab Mới nhất nên chuyển về tab đó để người viết thấy ngay.
      onPublished();
    } catch (error) {
      titleInput.setAttribute('aria-invalid', /title/i.test(error.message || '') ? 'true' : 'false');
      if (!/title/i.test(error.message || '')) composeEditor.area.setAttribute('aria-invalid', 'true');
      setComposeStatus(toVietnameseMessage(error), 'error');
    } finally {
      composeSending = false;
      compose.inert = false;
      button.classList.remove('is-loading');
      button.textContent = t('Đăng');
      syncComposeSubmit();
    }
  }

  /** Tài khoản đang bị tạm khoá viết: báo thời hạn và khoá ô viết bài. */
  function applyMute() {
    const until = user?.mutedUntil ? new Date(user.mutedUntil) : null;
    const muted = Boolean(until && until.getTime() > Date.now());
    const notice = qs('[data-mute-notice]');
    notice.hidden = !muted;
    notice.textContent = muted ? t('Tài khoản đang bị tạm khoá chức năng viết đến {date}. Bạn vẫn có thể đọc bài viết.', { date: until.toLocaleString(currentLocale()) }) : '';
    compose.classList.toggle('is-disabled', muted);
    compose.setAttribute('aria-disabled', String(muted));
    // Nút nổi cũng phải theo trạng thái khoá viết như form gốc, kể cả lúc form đang ở dialog.
    composeMuted = muted;
    qs('[data-compose-title]').disabled = muted;
    composeEditor.area.contentEditable = String(!muted);
    composeEditor.toolbar.inert = muted;
    syncComposeSubmit();
    syncComposeFab();
  }

  // Figma 344:2714 / 344:2918: dialog dùng một form; cập nhật ngưỡng khi header đổi chiều cao ở mobile.
  composeFab.addEventListener('click', openComposeDialog);
  qs('[data-compose-dialog-close]').addEventListener('click', closeComposeDialog);
  composeDialog.addEventListener('close', restoreCompose);
  const composeHeaderObserver = new ResizeObserver(observeComposeSlot);
  composeHeaderObserver.observe(qs('[data-component="header"]'));
  observeComposeSlot();
  qs('[data-compose-title]').addEventListener('focus', openCompose);
  qs('[data-compose-title]').addEventListener('input', syncComposeSubmit);

  /** Bấm hoặc nhấn Enter vào ô viết khi chưa đăng nhập thì dẫn tới trang đăng nhập. */
  function handleSignedOutCompose(event) {
    if (!user && (event.type === 'click' || event.key === 'Enter')) {
      event.preventDefault();
      goToLogin();
    }
  }
  qs('[data-compose-title]').addEventListener('click', handleSignedOutCompose);
  qs('[data-compose-title]').addEventListener('keydown', handleSignedOutCompose);

  /** Nút Huỷ: thu gọn ô viết, xoá bản nháp và thông báo cũ; đóng dialog nếu đang viết từ nút nổi. */
  function cancelCompose() {
    resetCompose();
    setComposeStatus('');
    closeComposeDialog();
  }
  qs('[data-compose-cancel]').addEventListener('click', cancelCompose);
  compose.addEventListener('click', handleComposeTool);
  compose.addEventListener('submit', submitCompose);
  document.addEventListener('pointerdown', collapseEmptyCompose);
  document.addEventListener('keydown', collapseEmptyCompose);

  /** Đồng bộ phiên tải xong, gồm tên, avatar và quyền viết. */
  function setViewer(viewer) {
    user = viewer;
    renderComposeIdentity();
    applyMute();
  }

  /** Cập nhật danh mục ngay cả khi người dùng đã mở form từ trước. */
  function setTags(catalog) {
    tags = catalog;
    renderComposeTags();
  }

  /** Mở editor từ liên kết đăng bài và đưa con trỏ vào nội dung. */
  function open() {
    openCompose();
    composeEditor.focus();
  }

  /** Dừng observer khi rời trang hẳn. */
  function disconnect() {
    composeObserver?.disconnect();
    composeHeaderObserver.disconnect();
  }

  return { setViewer, setTags, open, goToLogin, disconnect };
}
