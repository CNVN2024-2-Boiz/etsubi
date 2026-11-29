/** Ô viết bình luận gốc: quản lý nháp, trình soạn và quyền gửi. */
import { createComment } from '/services/api/comment.js';
import { createRichEditor } from '/components/rich-editor/rich-editor.js';
import { createPlaceChip } from '/components/rich-editor/place-chip.js';
import { openImageDialog } from '/components/rich-editor/image-dialog.js';
import { pickPlace } from '/components/place-picker/place-picker.js';
import { createStatusBadge, formatUntil, isMutedNow, modIcon } from '/components/moderation/moderation.js';
import { getCachedUser } from '/utils/auth.js';
import { el, qs } from '/utils/dom.js';
import { validateRichBytes } from '/utils/rich-text.js';
import { toVietnameseMessage } from '/utils/errors.js';
import { t } from '/utils/i18n.js';

// Bộ công cụ chung cho ô bình luận, ô sửa bình luận và ô trả lời, để ba nơi giống nhau.
export const COMMENT_TOOLS = ['emoji', '|', 'bold', 'italic', 'underline', 'strikeThrough', '|', 'link', 'image', 'pin', '|', 'removeFormat'];

/** Cập nhật danh sách sau khi gửi và cho trang áp lại quyền khi phiên hoặc bài thay đổi. */
export function createCommentComposer({ state, ensureSignedIn, addComment, renderComments, setLikeDisabled }) {
  // Editor bình luận dùng cùng ảnh HTTPS với bài viết; spoiler còn ở nháp.
  let commentOpen = false;
  let commentSending = false;
  let restoringCommentFocus = false;
  let commentPlace = null;
  const commentForm = qs('[data-comment-form]');
  const commentInput = qs('[data-comment-input]');
  const commentSubmit = qs('[data-comment-submit]');
  const expandedComment = qs('[data-comment-expanded]');
  const commentEditor = createRichEditor({ label: t('Viết bình luận'), placeholder: t('Chia sẻ cảm nhận của bạn…'), allowLinks: true, counter: 'comment',
    tools: COMMENT_TOOLS,
    onChange: commentContentChanged, onTool: handleCommentTool });
  commentEditor.area.setAttribute('aria-describedby', 'comment-hint');
  const commentPlaceBox = el('div', { className: 'rich-media' });
  commentEditor.media.append(commentPlaceBox);
  const spoiler = el('input', { type: 'checkbox', className: 'checkbox', 'data-comment-spoiler': '' });
  const cancelComment = el('button', { type: 'button', className: 'btn btn--ghost', 'data-comment-cancel': '' }, t('Huỷ'));
  const commentFooter = el('div', { className: 'post-comment-editor__footer' },
    el('label', { className: 'post-comment-editor__spoiler' }, spoiler, t('Bình luận này chứa spoiler')), cancelComment);
  commentEditor.root.append(commentFooter);
  expandedComment.append(commentEditor.root);

  /** Mở editor từ ô gọn và chuyển con trỏ vào body, không cần nhập hai lần. */
  function openCommentEditor() {
    if (restoringCommentFocus || commentOpen || commentSending || commentInput.disabled || !state.post) return;
    commentOpen = true;
    commentForm.classList.add('is-open');
    commentInput.hidden = true;
    expandedComment.hidden = false;
    commentFooter.append(commentSubmit);
    commentSubmit.textContent = t('Đăng bình luận');
    if (commentInput.value) { commentEditor.setHtml(commentInput.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')); commentInput.value = ''; }
    syncCommentForm();
    commentEditor.focus();
  }

  /** Huỷ hoặc thành công xoá nháp và trả nút Gửi về vị trí cũ. */
  function resetCommentEditor() {
    commentOpen = false;
    commentEditor.clear();
    commentPlace = null; spoiler.checked = false;
    renderCommentPlace();
    commentInput.value = '';
    commentInput.hidden = false;
    expandedComment.hidden = true;
    commentForm.classList.remove('is-open');
    expandedComment.after(commentSubmit);
    commentSubmit.textContent = t('Gửi');
    syncCommentForm();
  }

  /** Chip nhỏ nằm dưới chữ trong vùng body, không được gửi lẫn trong HTML bình luận. */
  function renderCommentPlace() {
    commentPlaceBox.replaceChildren(...(commentPlace ? [createPlaceChip(commentPlace, () => { commentPlace = null; renderCommentPlace(); })] : []));
    commentEditor.setToolPressed('pin', Boolean(commentPlace));
  }

  /** Ảnh chèn vào HTML, địa điểm giữ trong nháp và gửi kèm khi đăng bình luận. */
  async function handleCommentTool(tool) {
    if (commentSending) return;
    if (tool === 'image') {
      const image = await openImageDialog();
      if (image) commentEditor.insertImage(image);
    }
    else if (tool === 'pin') {
      const place = await pickPlace(commentPlace);
      if (place) { commentPlace = place; renderCommentPlace(); }
    }
  }

  /** Nút chỉ bật khi có chữ thật, giữ khoá trong thời gian đang gửi hoặc bị mute. */
  function syncCommentForm() {
    const empty = commentOpen ? commentEditor.isEmpty() : !commentInput.value.trim();
    commentSubmit.disabled = commentSending || commentInput.disabled || empty;
  }

  /** Chỉ gõ lại mới xoá lỗi cũ; việc bật/tắt nút sau request không được xoá aria-invalid. */
  function commentContentChanged() {
    commentInput.removeAttribute('aria-invalid');
    commentEditor.area.removeAttribute('aria-invalid');
    const hint = qs('[data-comment-hint]');
    hint.textContent = '';
    hint.classList.remove('field__hint--error');
    syncCommentForm();
  }

  /** Gửi HTML gồm ảnh HTTPS, link an toàn và toạ độ đang gắn; spoiler chưa gửi vì API chưa hỗ trợ. */
  async function submitComment(event) {
    event.preventDefault();
    if (!commentOpen) { openCommentEditor(); return; }
    if (commentSending || state.post.comments_locked || commentInput.disabled || commentEditor.isEmpty() || !await ensureSignedIn()) return;
    const hint = qs('[data-comment-hint]');
    const content = commentEditor.getHtml();
    const validation = validateRichBytes(content, 10000, t('Bình luận'));
    if (validation) { hint.textContent = validation; commentEditor.area.setAttribute('aria-invalid', 'true'); return; }
    state.viewer = getCachedUser();
    commentSending = true;
    commentForm.inert = true;
    commentSubmit.disabled = true;
    commentSubmit.classList.add('is-loading');
    commentSubmit.textContent = t('Đang đăng...');
    const omittedSpoiler = spoiler.checked;
    try {
      const comment = await createComment(state.post.id, content, null, { postAuthorId: state.post.author_id,
        latitude: commentPlace?.latitude, longitude: commentPlace?.longitude });
      addComment(comment);
      resetCommentEditor();
      hint.textContent = t('Đã đăng bình luận.')
        + (omittedSpoiler ? ' ' + t('Spoiler chưa được lưu vì máy chủ chưa hỗ trợ.') : '');
      renderComments();
    } catch (error) {
      commentEditor.area.setAttribute('aria-invalid', 'true');
      hint.textContent = toVietnameseMessage(error);
      hint.classList.add('field__hint--error');
    } finally {
      commentSending = false;
      commentForm.inert = false;
      commentSubmit.classList.remove('is-loading');
      commentSubmit.textContent = commentOpen ? t('Đăng bình luận') : t('Gửi');
      syncCommentForm();
    }
  }

  /** Trả focus về ô gọn sau Huỷ/Escape mà không kích hoạt listener mở editor trở lại. */
  function focusCollapsedComment() {
    restoringCommentFocus = true;
    commentInput.focus({ preventScroll: true });
    restoringCommentFocus = false;
  }

  // Escape chỉ thu gọn nháp trống; picker và các popover xử lý Escape riêng trước form.
  commentForm.addEventListener('keydown', event => {
    if (event.key === 'Escape' && commentOpen && commentEditor.isEmpty() && !commentPlace && !spoiler.checked) {
      event.preventDefault(); resetCommentEditor(); focusCollapsedComment();
    }
  });
  cancelComment.addEventListener('click', () => { resetCommentEditor(); qs('[data-comment-hint]').textContent = ''; focusCollapsedComment(); });
  commentInput.addEventListener('focus', openCommentEditor);
  commentInput.addEventListener('click', openCommentEditor);
  // Sau Huỷ ô gọn vẫn có focus, gõ ngay sẽ mở lại editor và giữ ký tự vừa nhập.
  commentInput.addEventListener('input', openCommentEditor);

  /** Khoá bình luận hoặc người xem đang bị cấm viết thì ẩn ô viết và nói rõ lý do. */
  function applyCommentPermissions() {
    const notice = qs('[data-comment-notice]');
    const locked = state.post.comments_locked;
    const muted = isMutedNow(state.viewer?.mutedUntil);
    // Nhãn "Đã khoá bình luận" cạnh tiêu đề Thảo luận (mọi người thấy).
    qs('[data-locked-badge]').replaceChildren(locked ? createStatusBadge('locked') : '');
    notice.hidden = !locked && !muted;
    if (locked) {
      // Khoá bình luận: thay ô nhập bằng thông báo xám có ổ khoá.
      notice.className = 'post-notice post-notice--locked';
      notice.replaceChildren(modIcon('lock', 16), el('span', {}, t('Bình luận đã bị khoá cho bài viết này.')));
    } else if (muted) {
      // Bị tắt tiếng: thông báo vàng, ô nhập vẫn hiện nhưng bị khoá như Figma.
      notice.className = 'post-notice post-notice--muted';
      notice.replaceChildren(modIcon('mute', 16), el('span', {}, t('Bạn đang bị tắt tiếng đến {date} nên chưa thể bình luận.', { date: formatUntil(state.viewer.mutedUntil) })));
    }
    commentForm.hidden = locked;
    commentForm.classList.toggle('is-disabled', muted);
    commentInput.disabled = muted;
    commentEditor.area.contentEditable = String(!muted);
    expandedComment.inert = muted;
    syncCommentForm();
    // Người bị tắt tiếng cũng không thả cảm xúc được (mọi thao tác ghi bị chặn).
    if (state.viewer) {
      setLikeDisabled(muted);
    }
  }

  qs('[data-comment-input]').addEventListener('input', syncCommentForm);
  qs('[data-comment-form]').addEventListener('submit', submitComment);

  return applyCommentPermissions;
}
