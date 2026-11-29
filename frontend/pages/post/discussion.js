/** Thảo luận của trang đọc bài: tải danh sách, soạn, trả lời, sửa và kiểm duyệt bình luận. */
import { createCommentComposer, COMMENT_TOOLS } from '/pages/post/comment-composer.js';
import { getAuthorLabel, getAuthorHandle } from '/services/api/posts.js';
import { listComments, createComment, updateComment, deleteComment, translateComment, getEmbeddedAuthor } from '/services/api/comment.js';
import { listCommentsForStaff, setCommentStatus, restoreComment, setUserMute } from '/services/api/manage.js';
import {
  isStaff,
  canModerateUser,
  isMutedNow,
  formatUntil,
  createStaffTag,
  createStatusBadge,
  createStaffBox,
  createMenu,
  modIcon,
  openConfirmDialog,
  openMuteDialog,
} from '/components/moderation/moderation.js';
import { openReportDialog } from '/components/report-dialog/report-dialog.js';
import { getUser } from '/services/api/users.js';
import { el, qs, escapeHtml } from '/utils/dom.js';
import { wrapJapanese } from '/utils/text.js';
import { richToPlainText, sanitizeRichHtml, validateRichBytes } from '/utils/rich-text.js';
import { renderPostedContent } from '/utils/mention.js';
import { isCommentEdited } from '/utils/comment-time.js';
import { createRichEditor, editorIcon } from '/components/rich-editor/rich-editor.js';
import { createPlaceChip } from '/components/rich-editor/place-chip.js';
import { openImageDialog } from '/components/rich-editor/image-dialog.js';
import { pickPlace } from '/components/place-picker/place-picker.js';
import { createCommentPlace } from '/components/place-picker/comment-place.js';
import { toVietnameseMessage, translationErrorMessage } from '/utils/errors.js';
import { routes } from '/utils/routes.js';
import { registerLeaveGuard } from '/utils/leave-guard.js';
import { currentLocale, t } from '/utils/i18n.js';

/** Dùng chung bài viết và phiên người xem; giữ trạng thái bình luận trong trang này. */
export function createDiscussion({
  state, placeholder, ensureSignedIn, fillAvatar, showActionStatus, setLikeDisabled,
}) {
  let comments = [];
  const commentAuthors = new Map();
  let targetCommentId = commentIdFromHash();

  // Một bình luận được sửa tại một thời điểm; các map con được dọn trước khi vẽ lại danh sách.
  let activeCommentEdit = null;
  // Khung trả lời độc lập với ô bình luận gốc và giữ lại khi danh sách vẽ lại.
  let activeReply = null;
  let replyDiscard = null;
  let commentPlaceViews = [];

  /** Đọc mã bình luận từ hash; chỉ nhận đúng định dạng UUID để không dùng dữ liệu lạ làm id phần tử. */
  function commentIdFromHash() {
    const match = location.hash.match(/^#comment-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/iu);
    return match ? match[1].toLowerCase() : null;
  }

  /** In ngày bình luận đủ năm và giờ theo múi giờ của người xem. */
  function formatCommentTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    // Giữ cùng dấu phân tách ngày và giờ cho mọi ngôn ngữ, dùng chữ số theo giao diện.
    const pad = new Intl.NumberFormat(currentLocale(), { minimumIntegerDigits: 2, useGrouping: false });
    const year = date.getFullYear().toLocaleString(currentLocale(), { useGrouping: false });
    return pad.format(date.getDate()) + '/' + pad.format(date.getMonth() + 1) + '/' + year
      + ' · ' + pad.format(date.getHours()) + ':' + pad.format(date.getMinutes());
  }

  /* ===== Kiểm duyệt bình luận ===== */

  /** Một menu dọc cho mọi quyền: dịch, sửa/xoá của tác giả, rồi các thao tác staff. */
  function createCommentMenu(comment, author, text, note) {
    const canMute = author && canModerateUser(state.viewer, author);
    const own = Boolean(state.viewer?.id && state.viewer.id === comment.user_id);
    const items = [];
    // Bình luận đã xoá chỉ staff có thao tác khôi phục; không cho sửa/dịch nội dung đã xoá.
    if (!comment.is_deleted) {
      items.push({ icon: 'languages', label: comment.showTranslation ? t('Xem bản gốc') : t('Dịch bình luận'),
        onSelect: button => toggleCommentTranslation(comment, button, text, note) });
      if (own) items.push({ icon: 'pencil', label: t('Sửa bình luận'), disabled: isMutedNow(state.viewer?.mutedUntil),
        onSelect: () => startCommentEdit(comment) }, 'divider',
        { icon: 'trash', label: t('Xoá bình luận…'), danger: true,
          onSelect: button => isStaff(state.viewer) ? moderateComment(comment, 'delete') : handleDelete(comment, button, note) });
    }
    // Cùng một menu giữ đầy đủ ẩn/hiện, xoá/khôi phục và tắt tiếng như batch trước.
    if (isStaff(state.viewer)) {
      if (items.length) items.push('divider');
      if (comment.is_deleted) items.push({ icon: 'restore', label: t('Khôi phục bình luận'), onSelect: () => moderateComment(comment, 'restore') });
      else {
        items.push({ icon: comment.status === 'hidden' ? 'eye' : 'eyeOff', label: comment.status === 'hidden' ? t('Hiện lại bình luận') : t('Ẩn bình luận'),
          onSelect: () => moderateComment(comment, comment.status === 'hidden' ? 'show' : 'hide') });
        if (!own) items.push({ icon: 'trash', label: t('Xoá bình luận…'), danger: true, onSelect: () => moderateComment(comment, 'delete') });
      }
      items.push(
        canMute
          ? { icon: 'mute', label: t('Tắt tiếng người viết…'), onSelect: () => muteAuthor(author) }
          : { icon: 'mute', label: t('Tắt tiếng người viết…'), sub: t('Không thể với người cùng cấp hoặc cao hơn'), disabled: true });
    }
    // Người đã đăng nhập báo cáo được bình luận của người khác (chưa bị xoá).
    if (state.viewer && !own && !comment.is_deleted) {
      items.push('divider', { icon: 'flag', label: t('Báo cáo bình luận…'), onSelect: () => reportComment(comment, author) });
    }
    if (!items.length) return null;
    return createMenu(el('button', { type: 'button', className: 'post-comment__more', 'aria-label': t('Tuỳ chọn bình luận'),
      disabled: activeCommentEdit?.id === comment.id && activeCommentEdit.sending }, modIcon('moreVertical', 18)), { items });
  }

  /** Mở hộp thoại báo cáo bình luận, kèm tên người viết và 60 ký tự đầu của bình luận. */
  function reportComment(comment, author) {
    const text = richToPlainText(comment.content);
    openReportDialog({
      targetType: 'comment',
      targetId: comment.id,
      summary: (author ? getAuthorLabel(author) + ' · ' : '') + '“' + text.slice(0, 60) + (text.length > 60 ? '…' : '') + '”',
    });
  }

  /** Ẩn, hiện lại, xoá hoặc khôi phục một bình luận (staff), luôn qua hộp thoại xác nhận. */
  function moderateComment(comment, action) {
    const texts = {
      hide: ['eyeOff', t('Ẩn bình luận này?'), t('Thành viên thường không còn thấy bình luận. Staff vẫn thấy và có thể hiện lại.'), t('Ẩn bình luận')],
      show: ['eye', t('Hiện lại bình luận?'), t('Bình luận hiện lại với mọi người.'), t('Hiện lại')],
      delete: ['trash', t('Xoá bình luận này?'), t('Mọi người thấy dòng giữ chỗ "Bình luận này đã bị xoá". Staff vẫn khôi phục được.'), t('Xoá bình luận')],
      restore: ['restore', t('Khôi phục bình luận?'), t('Bình luận hiện lại với mọi người như trước khi bị xoá.'), t('Khôi phục')],
    };
    const [iconName, title, text, label] = texts[action];
    const author = commentAuthors.get(comment.user_id);
    openConfirmDialog({
      icon: iconName,
      title,
      subtitle: (author ? getAuthorLabel(author) + ' · ' : '') + '“' + richToPlainText(comment.content).slice(0, 60) + (richToPlainText(comment.content).length > 60 ? '…' : '') + '”',
      body: [el('p', { className: 'mod-dialog__text' }, text)],
      confirmLabel: label,
      confirmIcon: iconName,
      onConfirm: async () => {
        let updated;
        if (action === 'hide' || action === 'show') {
          updated = await setCommentStatus(comment.id, action === 'hide' ? 'hidden' : 'visible');
        } else if (action === 'delete') {
          await deleteComment(comment.id);
          updated = { ...comment, is_deleted: true };
        } else {
          updated = await restoreComment(comment.id);
        }
        comments = comments.map(item => (item.id === comment.id ? { ...item, ...updated } : item));
        renderComments();
      },
    });
  }

  /** Tắt tiếng người viết bình luận ngay từ menu bình luận. */
  function muteAuthor(author) {
    openMuteDialog(author, async until => {
      const updated = await setUserMute(author.id, until);
      commentAuthors.set(author.id, { ...author, ...updated });
      showActionStatus(t('{name} bị tắt tiếng đến {date}.', { name: getAuthorLabel(author), date: formatUntil(updated.muted_until) }));
    });
  }

  /* ===== Thảo luận ===== */

  /** Sửa ngay dưới hàng tác giả, dùng cùng toolbar và dialog với ô đăng bình luận. */
  function startCommentEdit(comment) {
    if (activeCommentEdit?.sending || state.viewer?.id !== comment.user_id || isMutedNow(state.viewer?.mutedUntil)) return;
    activeCommentEdit?.destroy();
    let original = sanitizeRichHtml(comment.content, { allowLinks: true });
    let place = Number.isFinite(comment.latitude) && Number.isFinite(comment.longitude)
      ? { latitude: comment.latitude, longitude: comment.longitude, name: comment.place_name || t('Vị trí đã chọn') } : null;
    const originalPlace = JSON.stringify(place);
    const spoilerInput = el('input', { type: 'checkbox', className: 'checkbox', checked: Boolean(comment.is_spoiler) });
    const status = el('p', { id: 'comment-edit-error', className: 'field__hint field__hint--error', role: 'alert' });
    const save = el('button', { type: 'submit', className: 'btn btn--primary', disabled: true }, t('Lưu thay đổi'));
    const cancel = el('button', { type: 'button', className: 'btn btn--ghost' }, t('Huỷ'));
    const editor = createRichEditor({ label: t('Sửa bình luận'), allowLinks: true, counter: 'comment',
      tools: COMMENT_TOOLS,
      onChange: sync, onTool: tool });
    const placeBox = el('div', { className: 'rich-media' });
    editor.media.append(placeBox);
    editor.area.setAttribute('aria-describedby', status.id);
    const form = el('form', { className: 'post-comment-editor post-comment-editor--edit', novalidate: true }, editor.root, status);
    editor.root.append(el('div', { className: 'post-comment-editor__footer' },
      el('label', { className: 'post-comment-editor__spoiler' }, spoilerInput, t('Bình luận này chứa spoiler')), cancel, save));
    const session = { id: comment.id, root: form, sending: false, destroy: () => editor.destroy() };
    activeCommentEdit = session;

    /** Nội dung rỗng hoặc toàn bộ nháp không đổi thì không gửi PATCH thừa. */
    function sync() {
      const unchanged = editor.getHtml() === original && JSON.stringify(place) === originalPlace && spoilerInput.checked === Boolean(comment.is_spoiler);
      save.disabled = session.sending || editor.isEmpty() || unchanged;
      editor.area.removeAttribute('aria-invalid');
      status.textContent = '';
    }
    /** Gắn hoặc bỏ địa điểm đồng bộ nút pin; toạ độ được gửi cùng nội dung khi lưu. */
    function renderEditPlace() {
      placeBox.replaceChildren(...(place ? [createPlaceChip(place, () => { place = null; renderEditPlace(); sync(); })] : []));
      editor.setToolPressed('pin', Boolean(place));
    }
    /** Công cụ ảnh dùng dialog chung, công cụ pin giữ nháp khi người dùng Huỷ. */
    async function tool(name) {
      if (session.sending) return;
      if (name === 'image') {
        const image = await openImageDialog();
        if (image && activeCommentEdit === session) editor.insertImage(image);
      } else if (name === 'pin') {
        const selected = await pickPlace(place);
        if (selected && activeCommentEdit === session) { place = selected; renderEditPlace(); sync(); }
      }
    }
    /** Huỷ giữ nguyên bản gốc và chỉ tháo listener của editor đang sửa. */
    function close() {
      if (session.sending) return;
      editor.destroy();
      // Phản hồi chậm của phiên cũ không được đóng editor khác vừa mở sau đó.
      if (activeCommentEdit === session) activeCommentEdit = null;
      renderComments();
    }
    /** Lưu HTML đã lọc trong giới hạn byte; lỗi vẫn giữ nháp và thông báo dưới editor. */
    async function submit(event) {
      event.preventDefault();
      if (save.disabled || session.sending) return;
      const content = editor.getHtml();
      const error = validateRichBytes(content, 10000, t('Bình luận'));
      if (error) { status.textContent = error; editor.area.setAttribute('aria-invalid', 'true'); return; }
      session.sending = true; form.inert = true; save.disabled = true; save.textContent = t('Đang lưu...');
      // Vẽ lại nút menu để khoá thao tác ngoài form trong lúc PATCH đang gửi.
      renderComments();
      try {
        const updated = await updateComment(comment.id, content, place ? { latitude: place.latitude, longitude: place.longitude } : {});
        comments = comments.map(item => item.id === comment.id ? { ...item, ...updated, translation: null, showTranslation: false } : item);
        session.sending = false; close();
        showActionStatus(t('Đã lưu bình luận.')
          + (spoilerInput.checked !== Boolean(comment.is_spoiler) ? ' ' + t('Spoiler chưa được lưu vì máy chủ chưa hỗ trợ.') : ''));
      } catch (failure) {
        status.textContent = toVietnameseMessage(failure);
        editor.area.setAttribute('aria-invalid', 'true');
      } finally {
        session.sending = false; form.inert = false; save.disabled = false; save.textContent = t('Lưu thay đổi');
        if (activeCommentEdit === session) renderComments();
      }
    }
    // Escape trong popover được editor giữ lại; Escape ở body đóng toàn bộ form sửa.
    form.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); } });
    cancel.addEventListener('click', close);
    spoilerInput.addEventListener('change', sync);
    form.addEventListener('submit', submit);
    editor.setHtml(original);
    // Renderer bọc nội dung cũ trong p; lấy mốc sau chuẩn hoá để không coi mở form là một thay đổi.
    original = editor.getHtml();
    renderEditPlace(); sync(); renderComments(); editor.focus();
  }

  /** Cập nhật số bình luận thật trong tiêu đề "Thảo luận (n)" (không tính bình luận đã xoá). */
  function renderCommentCount() {
    // Chỉ đếm bình luận mọi người thấy (không tính bình luận đã ẩn hoặc đã xoá mà staff vẫn thấy).
    const visible = comments.filter(comment => !comment.is_deleted && comment.status !== 'hidden').length;
    qs('[data-comment-count]').textContent = visible;
  }

  /** Bấm "Dịch" của một bình luận: tải bản dịch một lần, sau đó đổi qua lại với bản gốc. */
  async function toggleCommentTranslation(comment, button, textNode, note) {
    if (comment.showTranslation) {
      comment.showTranslation = false;
      renderPostedContent(textNode, comment.content, { allowLinks: true });
      note.textContent = '';
      renderComments();
      return;
    }
    if (!comment.translation) {
      if (!await ensureSignedIn()) {
        return;
      }
      button.disabled = true;
      note.classList.remove('is-error');
      note.textContent = t('Đang dịch…');
      try {
        comment.translation = await translateComment(comment.id);
      } catch (error) {
        note.textContent = translationErrorMessage(error);
        note.classList.add('is-error');
        return;
      } finally {
        button.disabled = false;
      }
    }
    comment.showTranslation = true;
    renderPostedContent(textNode, comment.translation.content, { allowLinks: true });
    note.classList.remove('is-error');
    note.textContent = comment.translation.translated ? t('Đang xem bản dịch.') : t('Bình luận đã ở ngôn ngữ của bạn.');
    renderComments();
  }

  /** Xoá bình luận của chính mình: bấm lần đầu đổi thành "Xác nhận xoá", bấm lần hai mới gọi API. */
  async function handleDelete(comment, button, note) {
    if (button.dataset.confirm !== 'true') {
      button.dataset.confirm = 'true';
      button.textContent = t('Xác nhận xoá');
      return;
    }
    button.disabled = true;
    try {
      await deleteComment(comment.id);
      comments = comments.filter(item => item.id !== comment.id);
      renderComments();
    } catch (error) {
      button.disabled = false;
      note.textContent = toVietnameseMessage(error);
      note.classList.add('is-error');
    }
  }

  /** Chỉ cho phép trả lời bình luận hiện khi người xem có quyền gửi. */
  function canReply(comment) {
    return state.viewer && !state.post.comments_locked && !state.deletedAt && !isMutedNow(state.viewer.mutedUntil)
      && !comment.is_deleted && comment.status !== 'hidden';
  }

  /** Gắn bình luận mới và giữ hồ sơ người gửi sẵn có để không đợi thêm một lần tải tên. */
  function addComment(comment) {
    comments.push(comment);
    const viewer = state.viewer;
    if (viewer && !commentAuthors.has(viewer.id)) {
      commentAuthors.set(viewer.id, { id: viewer.id, username: viewer.username,
        displayname: viewer.displayname, avatar_url: viewer.avatarUrl });
    }
  }

  /** Tháo form trả lời và đưa focus về nút mở khi người dùng Huỷ. */
  function closeReply(session, restoreFocus = false) {
    if (activeReply !== session) return;
    activeReply = null;
    session.editor.destroy();
    const slot = session.form.parentElement;
    session.form.remove();
    if (slot && !slot.children.length) slot.hidden = true;
    const trigger = document.getElementById('comment-' + session.id)?.querySelector('[data-reply-open]');
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger?.focus();
  }

  /** Khi nháp đã đổi, hỏi trước khi mở câu trả lời khác, đóng form hoặc đăng xuất. */
  async function discardReply(restoreFocus = false) {
    const session = activeReply;
    if (!session) return true;
    if (session.sending || replyDiscard) return false;
    if (session.editor.getHtml() !== session.initialHtml) {
      replyDiscard = openConfirmDialog({
        icon: 'trash', title: t('Bỏ nội dung trả lời?'), confirmLabel: t('Bỏ bản nháp'),
        onConfirm: () => {},
      });
      const confirmed = await replyDiscard;
      replyDiscard = null;
      if (!confirmed) {
        if (activeReply === session && session.form.isConnected) session.editor.focus();
        return false;
      }
    }
    closeReply(session, restoreFocus);
    return true;
  }

  /** Mở đúng dòng, điền handle thật và dùng editor bình luận với bố cục gọn của khung trả lời. */
  async function startReply(comment) {
    if (!canReply(comment)) return;
    if (activeReply?.id === comment.id) {
      activeReply.editor.focus();
      return;
    }
    if (!await discardReply() || activeReply || !canReply(comment)) return;
    const author = commentAuthors.get(comment.user_id) ?? await getUser(comment.user_id).catch(() => null);
    // Hồ sơ tải chậm có thể trùng lúc redraw hoặc người dùng mở một khung khác.
    const slot = document.getElementById('reply-slot-' + comment.id);
    const trigger = document.getElementById('comment-' + comment.id)?.querySelector('[data-reply-open]');
    if (activeReply || !canReply(comment) || !slot || !trigger) return;
    const label = author ? t('Trả lời {name}', { name: getAuthorLabel(author) }) : t('Trả lời');
    const handle = author?.username ? getAuthorHandle(author) : '';
    const labelId = 'reply-label-' + comment.id;
    const status = el('p', { id: 'reply-error-' + comment.id, className: 'field__hint field__hint--error', role: 'alert' });
    const cancel = el('button', { type: 'button', className: 'btn btn--secondary btn--sm' }, t('Huỷ'));
    const send = el('button', { type: 'submit', className: 'btn btn--primary btn--sm', disabled: true }, t('Gửi trả lời'));
    const editor = createRichEditor({ label, allowLinks: true, counter: 'comment', tools: COMMENT_TOOLS, onChange: sync, onTool: replyTool });
    // Địa điểm gắn kèm nằm dưới chữ như ô bình luận chính, gửi cùng toạ độ khi đăng.
    let place = null;
    const placeBox = el('div', { className: 'rich-media' });
    editor.media.append(placeBox);
    editor.area.setAttribute('aria-labelledby', labelId);
    editor.area.setAttribute('aria-describedby', status.id);
    // Nhãn nằm trong editor, cùng hàng với thanh công cụ; ô nhập ở dòng dưới.
    editor.root.prepend(el('p', { className: 'post-comment-reply__label', id: labelId }, wrapJapanese(label)));
    const form = el('form', { id: 'reply-form-' + comment.id, className: 'post-comment-reply', novalidate: true },
      editor.root, status, el('div', { className: 'post-comment-reply__actions' }, cancel, send));
    const session = { id: comment.id, editor, form, initialHtml: '', sending: false };
    activeReply = session;

    /** Hiện chip địa điểm đang gắn và đồng bộ trạng thái nút ghim. */
    function renderReplyPlace() {
      placeBox.replaceChildren(...(place ? [createPlaceChip(place, () => { place = null; renderReplyPlace(); })] : []));
      editor.setToolPressed('pin', Boolean(place));
    }

    /** Nút ảnh chèn ảnh vào nội dung; nút ghim chọn địa điểm, giống ô bình luận chính. */
    async function replyTool(tool) {
      if (session.sending) return;
      if (tool === 'image') {
        const image = await openImageDialog();
        if (image) editor.insertImage(image);
      } else if (tool === 'pin') {
        const picked = await pickPlace(place);
        if (picked) { place = picked; renderReplyPlace(); }
      }
    }

    /** Chỉ có handle điền sẵn thì chưa gửi được; lỗi mất khi người dùng tiếp tục sửa. */
    function sync() {
      const onlyHandle = editor.getPlainText() === handle && !editor.area.querySelector('img');
      send.disabled = session.sending || editor.isEmpty() || onlyHandle;
      editor.area.removeAttribute('aria-invalid');
      status.textContent = '';
    }

    /** Gửi theo mã bình luận được bấm; service gửi cả thông báo trả lời và nhắc tên. */
    async function submit(event) {
      event.preventDefault();
      if (send.disabled || session.sending || !canReply(comment)) return;
      const content = editor.getHtml();
      const validation = validateRichBytes(content, 10000, t('Bình luận'));
      if (validation) {
        status.textContent = validation;
        editor.area.setAttribute('aria-invalid', 'true');
        return;
      }
      session.sending = true;
      form.inert = true;
      send.disabled = true;
      send.textContent = t('Đang đăng...');
      try {
        if (!await ensureSignedIn()) return;
        const reply = await createComment(state.post.id, content, comment.id,
          { postAuthorId: state.post.author_id, parentAuthorId: comment.user_id,
            latitude: place?.latitude, longitude: place?.longitude });
        addComment(reply);
        closeReply(session);
        renderComments();
        document.getElementById('comment-' + comment.id)?.querySelector('[data-reply-open]')?.focus();
        showActionStatus(t('Đã đăng bình luận.'));
      } catch (error) {
        status.textContent = toVietnameseMessage(error);
        editor.area.setAttribute('aria-invalid', 'true');
      } finally {
        form.inert = false;
        session.sending = false;
        send.disabled = false;
        send.textContent = t('Gửi trả lời');
        if (activeReply === session) editor.focus();
      }
    }

    // Khoảng trắng giữ con trỏ sau handle; người dùng có thể xoá hoặc sửa handle trước khi gửi.
    editor.setHtml(handle ? '<p>' + escapeHtml(handle) + '&nbsp;</p>' : '');
    session.initialHtml = editor.getHtml();
    trigger.setAttribute('aria-expanded', 'true');
    slot.hidden = false;
    slot.prepend(form);
    editor.focus();
    form.addEventListener('submit', submit);
    // Escape được ưu tiên cho công cụ editor đang mở; chỉ đóng form nếu sự kiện còn tự do.
    form.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        void discardReply(true);
      }
    });
    cancel.addEventListener('click', () => { void discardReply(true); });
  }

  // Header gọi chung hộp thoại khi đăng xuất để người dùng có thể giữ nháp trả lời.
  registerLeaveGuard(discardReply);

  /** Dựng một bình luận: avatar, tên, thời gian, nút Dịch/Xoá, nội dung và các trả lời bên dưới. */
  function createCommentNode(comment, replies = null) {
    const author = commentAuthors.get(comment.user_id);
    const profileHref = routes.userProfile(comment.user_id);
    const avatar = el('a', { className: 'avatar post-comment__avatar', href: profileHref,
      'aria-label': getAuthorLabel(author) || t('Hồ sơ') });
    if (author) {
      fillAvatar(avatar, author);
    } else {
      avatar.classList.add('post-comment__avatar--placeholder');
    }
    const who = el('div', { className: 'post-comment__who' },
      author ? el('a', { className: 'post-comment__name', href: profileHref }, wrapJapanese(getAuthorLabel(author)))
        : placeholder('post-comment__name-bar'),
      el('time', { className: 'post-comment__time', datetime: comment.created_at }, formatCommentTime(comment.created_at)
        + (isCommentEdited(comment.created_at, comment.updated_at) ? ' · ' + t('đã sửa') : '')));
    const staff = isStaff(state.viewer);
    const text = el('div', { className: 'post-comment__text' + (comment.is_deleted ? ' post-comment__text--deleted' : '') });
    if (comment.is_deleted) text.textContent = t('Bình luận này đã bị xoá.');
    else renderPostedContent(text, comment.showTranslation ? comment.translation.content : comment.content, { allowLinks: true });
    const note = el('p', { className: 'post-comment__note', role: 'status' }, comment.showTranslation ? t('Đang xem bản dịch.') : '');
    const tools = el('div', { className: 'post-comment__tools' });
    const menu = createCommentMenu(comment, author, text, note);
    if (menu) tools.append(menu);
    const content = el('div', { className: 'post-comment__content' }, el('div', { className: 'post-comment__head' }, who, tools), text);
    // Editor sửa được giữ cùng node khi hồ sơ tác giả tải bổ sung để không mất nháp.
    if (activeCommentEdit?.id === comment.id) {
      text.hidden = true;
      content.append(activeCommentEdit.root);
    } else if (!comment.is_deleted) {
      const place = createCommentPlace(comment);
      if (place) { commentPlaceViews.push(place); content.append(place.root); }
    }
    // Nút trả lời nằm ở cuối nội dung, trước khung soạn và các bình luận con.
    if (canReply(comment)) {
      const trigger = el('button', { className: 'post-comment__reply', type: 'button', 'data-reply-open': '',
        'aria-expanded': String(activeReply?.id === comment.id),
        'aria-controls': 'reply-slot-' + comment.id }, editorIcon('reply', 14), t('Trả lời'));
      trigger.addEventListener('click', () => { void startReply(comment); });
      content.append(trigger);
    }
    content.append(note);
    const isTarget = targetCommentId === comment.id;
    let node = el('div', { className: 'post-comment' + (comment.status === 'hidden' ? ' post-comment--hidden' : '') },
      el('div', { className: 'post-comment__row' + (isTarget ? ' is-target' : '') }, avatar, content));
    if (staff && comment.status === 'hidden' && !comment.is_deleted) {
      // Bình luận đang ẩn nằm trong khối viền đứt chỉ staff thấy, kèm nhãn "Đã ẩn".
      node = el('div', { className: 'post-comment' }, createStaffBox(
        el('div', { className: 'staff-box__top' }, createStaffTag(), createStatusBadge('hidden')), node));
    }
    // Id gắn ở khối ngoài cùng để link #comment-{id} tới được cả bình luận gốc, trả lời và khối staff.
    node.id = 'comment-' + comment.id;
    if (isTarget) {
      node.tabIndex = -1;
    }
    // Bình luận gốc tạo một cột; câu trả lời dùng ngay cột đó dù parent_id trỏ đến cấp sâu hơn.
    const open = activeReply?.id === comment.id && canReply(comment);
    const slot = el('div', { id: 'reply-slot-' + comment.id, className: replies ? 'post-comment__replies' : 'post-comment__reply-slot',
      hidden: !open && !replies?.length },
    open ? activeReply.form : null, replies?.map(reply => createCommentNode(reply)) ?? []);
    node.append(slot);
    return node;
  }

  /** Gom mọi cấp trả lời của một bình luận gốc để trả lời lồng nhau không bị mất và vẫn nhảy tới được. */
  function collectReplies(rootId) {
    const replies = [];
    const seen = new Set([rootId]);
    const parents = [rootId];
    while (parents.length) {
      const parentId = parents.pop();
      for (const comment of comments) {
        if (comment.parent_id === parentId && !seen.has(comment.id)) {
          seen.add(comment.id);
          replies.push(comment);
          parents.push(comment.id);
        }
      }
    }
    return replies;
  }

  /** Vẽ lại danh sách: bình luận gốc theo thứ tự đã chọn, trả lời luôn cũ trước dưới bình luận cha. */
  function renderComments() {
    // Bình luận bị xoá hoặc quyền thay đổi trong lúc tải bổ sung không được giữ editor cũ.
    if (activeCommentEdit && !comments.some(comment => comment.id === activeCommentEdit.id && !comment.is_deleted && comment.user_id === state.viewer?.id)) {
      activeCommentEdit.destroy(); activeCommentEdit = null;
    }
    commentPlaceViews.forEach(view => view.destroy());
    commentPlaceViews = [];
    const box = qs('[data-comments]');
    renderCommentCount();
    if (!comments.length) {
      // Bài đã khoá bình luận thì không mời người đọc viết bình luận đầu tiên.
      box.replaceChildren(el('p', { className: 'post-comments__note' }, state.post.comments_locked
        ? t('Chưa có bình luận nào.') : t('Chưa có bình luận nào. Hãy là người đầu tiên chia sẻ cảm nhận.')));
      return;
    }
    const order = qs('[data-comment-sort]').value;
    const byTime = (a, b) => new Date(a.created_at) - new Date(b.created_at);
    const ids = new Set(comments.map(comment => comment.id));
    // Trả lời có cha không còn trong danh sách được coi như bình luận gốc để không bị mất.
    const roots = comments.filter(comment => !comment.parent_id || !ids.has(comment.parent_id)).sort(byTime);
    if (order === 'newest') {
      roots.reverse();
    }
    // Giữ focus và vùng chọn khi danh sách được cập nhật trong lúc đang gõ trả lời.
    const focused = activeReply?.form.contains(document.activeElement) ? document.activeElement : null;
    const selection = focused === activeReply?.editor.area ? document.getSelection() : null;
    const anchor = selection?.anchorNode;
    const anchorOffset = selection?.anchorOffset;
    const focus = selection?.focusNode;
    const focusOffset = selection?.focusOffset;
    box.replaceChildren(...roots.map(root => createCommentNode(root, collectReplies(root.id).sort(byTime))));
    if (focused?.isConnected) {
      focused.focus({ preventScroll: true });
      if (selection && anchor && focus && activeReply.editor.area.contains(anchor) && activeReply.editor.area.contains(focus)) {
        selection.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
      }
    }
  }

  // Trạng thái nhảy tới bình luận: danh sách đã tải chưa, lượt nhảy mới nhất và còn được căn lại hay không.
  let commentsReady = false;
  let commentJumpVersion = 0;
  let commentJumpSettling = false;
  let commentJumpNotice = false;

  /** Cuộn tới bình luận đang trỏ tới, đặt focus để trình đọc màn hình đọc đúng chỗ. */
  function revealTargetComment() {
    const target = targetCommentId && document.getElementById('comment-' + targetCommentId);
    if (!target) {
      return false;
    }
    target.scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
    return true;
  }

  /** Tải lại danh sách khi bình luận mới xuất hiện sau lúc mở trang, giữ bản dịch đang xem của bình luận cũ. */
  async function refreshComments() {
    const previous = new Map(comments.map(comment => [comment.id, comment]));
    const fresh = await (isStaff(state.viewer) ? listCommentsForStaff(state.post.id) : listComments(state.post.id)) || [];
    comments = fresh.map(comment => ({
      ...comment,
      translation: previous.get(comment.id)?.translation,
      showTranslation: previous.get(comment.id)?.showTranslation,
    }));
    renderComments();
    await loadCommentAuthors();
  }

  /** Nhảy tới #comment-{id}: không thấy trong danh sách thì tải lại một lần rồi mới báo không tìm thấy. */
  async function jumpToHashComment({ reload = true } = {}) {
    const version = ++commentJumpVersion;
    const id = commentIdFromHash();
    const changed = targetCommentId !== id;
    targetCommentId = id;
    if (!commentsReady) {
      return;
    }
    // Lượt nhảy mới thay thế lời báo "không tìm thấy" của lượt trước, không xoá các thông báo khác.
    if (commentJumpNotice) {
      showActionStatus('');
      commentJumpNotice = false;
    }
    if (changed) {
      renderComments();
    }
    if (!id) {
      return;
    }
    if (reload && !document.getElementById('comment-' + id)) {
      try {
        await refreshComments();
      } catch (error) {
        if (version === commentJumpVersion) showActionStatus(toVietnameseMessage(error), true);
        return;
      }
      if (version !== commentJumpVersion) {
        return;
      }
    }
    commentJumpSettling = revealTargetComment();
    if (!commentJumpSettling) {
      commentJumpNotice = true;
      showActionStatus(t('Không tìm thấy bình luận này. Có thể bình luận đã bị xoá hoặc ẩn.'), true);
    }
  }

  // Người đọc tự cuộn hoặc thao tác thì không kéo trang về bình luận nữa khi tên tác giả tải xong.
  for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
    window.addEventListener(type, () => { commentJumpSettling = false; }, { passive: true });
  }

  /** Tải hồ sơ người bình luận lần lượt (không gửi dồn để tránh vượt giới hạn của máy chủ), vẽ lại sau mỗi người. */
  async function loadCommentAuthors() {
    for (const comment of comments) {
      const embedded = getEmbeddedAuthor(comment);
      if (embedded) {
        commentAuthors.set(comment.user_id, embedded);
      }
    }
    const missing = [...new Set(comments.map(comment => comment.user_id))]
      .filter(id => !commentAuthors.has(id));
    for (const id of missing) {
      try {
        commentAuthors.set(id, await getUser(id));
        renderComments();
      } catch {
        // Hồ sơ lỗi thì giữ thanh xám ở vị trí tên, không bịa tên.
      }
    }
  }

  /** Tải danh sách bình luận thật của bài. */
  async function loadComments() {
    try {
      // Staff thấy cả bình luận đang ẩn và đã xoá (để hiện lại hoặc khôi phục); người thường chỉ thấy bình luận đang hiện.
      comments = await (isStaff(state.viewer) ? listCommentsForStaff(state.post.id) : listComments(state.post.id)) || [];
      renderComments();
      commentsReady = true;
      await jumpToHashComment({ reload: false });
      await loadCommentAuthors();
      // Tên tác giả làm đổi chiều cao các dòng phía trên, căn lại một lần nếu người đọc chưa tự cuộn.
      if (commentJumpSettling) {
        revealTargetComment();
      }
    } catch (error) {
      qs('[data-comments]').replaceChildren(el('p', { className: 'post-comments__note' },
        t('Chưa tải được bình luận: {message}', { message: toVietnameseMessage(error) })));
    }
  }

  // Ô bình luận gốc dựng một lần, cùng dùng danh sách với các ô sửa và trả lời.
  const applyCommentPermissions = createCommentComposer({
    state, ensureSignedIn, addComment, renderComments, setLikeDisabled,
  });

  qs('[data-comment-sort]').addEventListener('change', renderComments);
  // Bấm thông báo khi đang ở sẵn bài này chỉ đổi hash, trang không tải lại.
  window.addEventListener('hashchange', () => { void jumpToHashComment(); });

  return { applyCommentPermissions, renderComments, loadComments };
}
