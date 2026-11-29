/** Trang đọc bài (Figma Reading Page): tải bài, tác giả, thảo luận và sidebar từ API thật. */
import { getAuthorLabel, getAuthorHandle } from '/services/api/posts.js';
import { createDiscussion } from '/pages/post/discussion.js';
import { mountHeader } from '/components/header/header.js';
import { mountFooter } from '/components/footer/footer.js';
import {
  getPost,
  getPostTags,
  listUserPosts,
  translatePost,
  getRelatedPosts,
  getPostPlace,
  updatePost,
  buildPostEdit,
  deletePost,
} from '/services/api/posts.js';
import { setCommentsLocked } from '/services/api/comment.js';
import { setPostStatus, restorePost, getPostForStaff } from '/services/api/manage.js';
import {
  isStaff,
  formatUntilFull,
  createStaffTag,
  createStatusBadge,
  createStaffBox,
  createStaffButton,
  createMenu,
  createMoreButton,
  openConfirmDialog,
} from '/components/moderation/moderation.js';
import { openReportDialog } from '/components/report-dialog/report-dialog.js';
import { getReactionSummary, getMyReaction, reactToPost, removeReaction, LIKE_EMOJI } from '/services/api/reactions.js';
import { bookmarkPost, unbookmarkPost, isPostBookmarked } from '/services/api/bookmarks.js';
import { followUser, unfollowUser, isFollowing, listFollowers } from '/services/api/follows.js';
import { getUser } from '/services/api/users.js';
import { fetchCurrentUser, getCachedUser, requireAuth } from '/utils/auth.js';
import { el, qs } from '/utils/dom.js';
import { initials } from '/utils/format.js';
import { wrapJapanese } from '/utils/text.js';
import { richToPlainText, validateRichBytes } from '/utils/rich-text.js';
import { renderPostedContent } from '/utils/mention.js';
import { createRichEditor, editorIcon } from '/components/rich-editor/rich-editor.js';
import { createPlaceChip } from '/components/rich-editor/place-chip.js';
import { openImageDialog } from '/components/rich-editor/image-dialog.js';
import { pickPlace } from '/components/place-picker/place-picker.js';
import { createPlaceMap } from '/components/place-picker/place-map.js';
import { reversePlace } from '/services/geo/nominatim.js';
import { toVietnameseMessage, translationErrorMessage } from '/utils/errors.js';
import { routes, searchUrl } from '/utils/routes.js';
import { currentLocale, t } from '/utils/i18n.js';

// Header có tab Diễn đàn đang chọn và ô tìm kiếm trong suốt như frame Figma; footer đầy đủ.
mountHeader(qs('[data-component="header"]'), { active: 'forum', searchForm: true });
mountFooter();

// Kanji trang trí cho ô vuông của bài liên quan, chọn theo tên tag (giống Trang chủ).
const TAG_KANJI = { general: '総', question: '問', discussion: '談', announcement: '告', showcase: '作' };

// Trạng thái trang: bài đang đọc, người xem, tác giả, bình luận và các bộ đếm thật.
const postId = new URLSearchParams(location.search).get('id');
const state = {
  post: null,
  viewer: getCachedUser(),
  author: null,
  tags: [],
  likeCount: null,
  myEmoji: null,
  bookmarked: false,
  following: false,
  postCount: null,
  followerCount: null,
  translated: null,
  showTranslation: false,
  // Thời điểm bài bị xoá trong phiên này (staff vẫn thấy bài và có nút Khôi phục).
  deletedAt: null,
};
/* ===== Tiện ích hiển thị ===== */

/** Thanh chờ tĩnh dùng khi dữ liệu chưa có, không giả nội dung. */
function placeholder(extraClass = '') {
  return el('span', { className: 'u-placeholder-bar ' + extraClass, 'aria-hidden': 'true' });
}

/** Báo lỗi chung của trang bằng vùng alert, không dùng alert() của trình duyệt. */
function showPageError(message) {
  const box = qs('[data-page-error]');
  box.textContent = message;
  box.hidden = false;
}

/** Hiện thông báo ngắn dưới nhóm nút thao tác (đã sao chép, lỗi lưu bài...). */
function showActionStatus(message, isError = false) {
  const status = qs('[data-action-status]');
  status.textContent = message;
  status.classList.toggle('is-error', isError);
}

/** Đổi ngày ISO thành "25/03/2026" theo giờ máy người xem. */
function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(currentLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Ước lượng thời gian đọc từ nội dung thật: 200 từ mỗi phút, chữ Nhật tính 500 ký tự mỗi phút. */
function readingMinutes(content) {
  const text = richToPlainText(content);
  const japanese = (text.match(/[぀-ヿ㐀-鿿]/gu) || []).length;
  const words = text.replace(/[぀-ヿ㐀-鿿]/gu, ' ').split(/\s+/u).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200 + japanese / 500));
}

/** Cờ theo tiếng mẹ đẻ (vi → VN, ja → JP, en → nhãn EN) như mô tả component Flag trong Figma. */
function createFlag(native, small = false) {
  const sizeClass = 'post-flag' + (small ? ' post-flag--sm' : '');
  if (native === 'vi' || native === 'ja') {
    const country = native === 'vi' ? 'vn' : 'jp';
    return el('img', {
      className: sizeClass,
      src: '/assets/icons/flag-' + country + '.svg',
      alt: native === 'vi' ? t('Việt Nam') : t('Nhật Bản'),
      width: small ? 26 : 29,
      height: small ? 18 : 20,
    });
  }
  if (native === 'en') {
    return el('span', { className: sizeClass + ' post-flag--label', title: t('Tiếng Anh') }, 'EN');
  }
  return null;
}

/** Avatar tròn: ảnh thật nếu có, hỏng ảnh thì quay về chữ đầu tên. */
function fillAvatar(avatar, user) {
  avatar.replaceChildren(initials(user.displayname || user.username));
  if (user.avatar_url) {
    const image = el('img', { src: user.avatar_url, alt: '', loading: 'lazy' });
    /** Ảnh lỗi thì hiện lại chữ đầu tên để không còn khung trống. */
    function useInitials() {
      avatar.replaceChildren(initials(user.displayname || user.username));
    }
    image.addEventListener('error', useInitials, { once: true });
    avatar.replaceChildren(image);
  }
  return avatar;
}

/** Đưa người chưa đăng nhập tới trang đăng nhập; trả về true nếu đã có phiên. */
async function ensureSignedIn() {
  return requireAuth();
}

/* ===== Cánh hoa ===== */

/** Mười cánh hoa tĩnh hai bên lề; vị trí và góc nằm trong token CSS, không inline style. */
function mountPetals() {
  // Mỗi cánh dùng đúng file SVG có kích thước khớp với Figma (đã đối chiếu khung bao).
  const files = [1, 3, 5, 1, 3, 11, 2, 6, 4, 12];
  const layer = qs('[data-petals]');
  files.forEach((file, index) => {
    layer.append(el('img', {
      className: 'post-petal post-petal--' + (index + 1),
      src: '/assets/illustrations/sakura-' + file + '.svg',
      alt: '',
    }));
  });
}

/* ===== Bài viết ===== */

/** Điền hàng tác giả: avatar, tên (liên kết hồ sơ), cờ, ngày đăng và thời gian đọc. */
function renderAuthorRow() {
  const { post, author } = state;
  const row = qs('[data-author]');
  const avatar = el('span', { className: 'post-author__avatar', 'aria-hidden': 'true' });
  const info = el('div', { className: 'post-author__info' });
  if (author) {
    fillAvatar(avatar, author);
    info.append(el('div', { className: 'post-author__name-row' },
      el('a', { className: 'post-author__name', href: routes.profile + '?id=' + encodeURIComponent(author.id) },
        wrapJapanese(getAuthorLabel(author)), createFlag(author.native)),
      // Nhãn "Đã ẩn" / "Đã xoá" chỉ staff thấy (người thường không mở được bài này).
      state.deletedAt ? createStatusBadge('deleted') : post.status === 'hidden' ? createStatusBadge('hidden') : null));
  } else {
    avatar.classList.add('post-author__avatar--placeholder');
    info.append(placeholder('u-placeholder-bar--title post-author__bar'));
  }
  info.append(el('p', { className: 'post-author__meta' },
    (author ? getAuthorHandle(author) + ' · ' : '') + formatDate(post.created_at) + ' · ' + t('{count} phút đọc', { count: readingMinutes(post.content) })));
  row.replaceChildren(avatar, info, createPostMenu() || '');
}

/** Nội dung bài và bản dịch luôn qua bộ dựng HTML an toàn, bài cũ vẫn giữ cách chia đoạn. */
function renderBody(content, language) {
  const body = qs('[data-body]');
  body.lang = ['ja', 'en'].includes(language) ? language : 'vi';
  renderPostedContent(body, content);
  if (!richToPlainText(content) && !body.querySelector('img')) body.append(el('p', { className: 'post-body__empty' }, t('Bài viết chưa có nội dung.')));
}

/** Hiện tiêu đề và thân bài theo bản gốc hoặc bản dịch đang chọn. */
function renderContent() {
  const { post, translated, showTranslation } = state;
  const useTranslation = showTranslation && translated;
  const title = useTranslation ? translated.title : post.title;
  const titleNode = qs('[data-title]');
  titleNode.replaceChildren(wrapJapanese(richToPlainText(title)));
  titleNode.lang = useTranslation ? translated.language : post.language === 'ja' ? 'ja' : '';
  if (!titleNode.lang) {
    titleNode.removeAttribute('lang');
  }
  renderBody(useTranslation ? translated.content : post.content, useTranslation ? translated.language : post.language);
  const button = qs('[data-translate]');
  button.setAttribute('aria-pressed', String(Boolean(useTranslation)));
  qs('[data-translate-label]').textContent = useTranslation ? t('Xem bản gốc') : t('Dịch bài viết');
}

/** Bấm "Dịch bài viết": gọi API một lần, lần sau chỉ đổi qua lại giữa bản gốc và bản dịch. */
async function toggleTranslation() {
  const status = qs('[data-translate-status]');
  status.classList.remove('is-error');
  if (state.showTranslation) {
    state.showTranslation = false;
    status.textContent = '';
    renderContent();
    return;
  }
  if (!state.translated) {
    if (!await ensureSignedIn()) {
      return;
    }
    const button = qs('[data-translate]');
    button.disabled = true;
    status.textContent = t('Đang dịch…');
    try {
      state.translated = await translatePost(state.post.id);
    } catch (error) {
      status.textContent = translationErrorMessage(error);
      status.classList.add('is-error');
      return;
    } finally {
      button.disabled = false;
    }
  }
  state.showTranslation = true;
  // API báo translated=false khi bài đã ở đúng ngôn ngữ của người xem.
  status.textContent = state.translated.translated ? t('Đang xem bản dịch.') : t('Bài viết đã ở ngôn ngữ của bạn.');
  renderContent();
}

/* ===== Kiểm duyệt bài viết (Figma 1:2435, khu "Bài viết") ===== */

/**
 * Nút "···" ở hàng tác giả: staff có menu "Kiểm duyệt bài viết" (ẩn/hiện, khoá bình luận, xoá);
 * tác giả có menu "Bài viết của bạn" (chỉnh sửa, khoá bình luận, xoá). Người khác không có nút.
 */
function createPostMenu() {
  const { post, viewer } = state;
  const staff = isStaff(viewer);
  const isAuthor = Boolean(viewer && viewer.id === post.author_id);
  // Khách chưa đăng nhập không có menu; bài đã xoá chỉ còn khối khôi phục cho staff.
  if (!viewer || state.deletedAt) {
    return null;
  }
  const items = [];
  if (isAuthor) {
    items.push({ icon: 'pencil', label: t('Chỉnh sửa bài viết'), onSelect: startEdit });
  }
  if (staff) {
    items.push(post.status === 'hidden'
      ? { icon: 'eye', label: t('Hiện lại bài viết'), onSelect: () => changePostStatus('published') }
      : { icon: 'eyeOff', label: t('Ẩn bài viết'), onSelect: () => changePostStatus('hidden') });
  }
  if (staff || isAuthor) {
    items.push(post.comments_locked
      ? { icon: 'unlock', label: t('Mở khoá bình luận'), onSelect: () => toggleCommentsLock(false) }
      : { icon: 'lock', label: t('Khoá bình luận'), onSelect: () => toggleCommentsLock(true) });
  }
  // Mọi người đã đăng nhập (kể cả staff) báo cáo được bài của người khác; email gửi về hộp thư kiểm duyệt.
  if (!isAuthor) {
    items.push({ icon: 'flag', label: t('Báo cáo bài viết…'), onSelect: reportPost });
  }
  if (staff || isAuthor) {
    items.push('divider', { icon: 'trash', label: t('Xoá bài viết…'), danger: true, onSelect: confirmDeletePost });
  }
  const header = staff ? { icon: 'shield', text: t('Kiểm duyệt bài viết') } : isAuthor ? { text: t('Bài viết của bạn') } : null;
  const menu = createMenu(createMoreButton(t('Tuỳ chọn bài viết')), { header, items });
  menu.classList.add('post-author__menu');
  return menu;
}

/** Mở hộp thoại báo cáo bài viết, kèm tiêu đề và tác giả để người dùng chắc đúng bài. */
function reportPost() {
  const author = getAuthorLabel(state.author);
  openReportDialog({
    targetType: 'post',
    targetId: state.post.id,
    summary: '“' + state.post.title + '”' + (author ? ' · ' + author : ''),
  });
}

/** Khối chỉ staff thấy ở đầu bài khi bài đang bị ẩn hoặc đã xoá; nội dung bài được làm mờ. */
function renderPostModeration() {
  const slot = qs('[data-post-staff]');
  const hidden = state.post.status === 'hidden';
  const deleted = Boolean(state.deletedAt);
  qs('[data-article]').classList.toggle('is-faded', hidden || deleted);
  slot.replaceChildren();
  if (!isStaff(state.viewer)) {
    return;
  }
  if (deleted) {
    slot.append(createStaffBox(el('div', { className: 'staff-box__top post-staff-row' }, createStaffTag(),
      el('span', { className: 'post-staff-row__text' }, t('Đã xoá lúc {time}', { time: formatUntilFull(state.deletedAt) })),
      createStaffButton('restore', t('Khôi phục'), confirmRestorePost))));
  } else if (hidden) {
    slot.append(createStaffBox(el('div', { className: 'staff-box__top post-staff-row' }, createStaffTag(),
      el('span', { className: 'post-staff-row__text' }, t('Bài viết đang bị ẩn khỏi mọi người.')),
      createStaffButton('eye', t('Hiện lại'), () => changePostStatus('published')))));
  }
}

/** Vẽ lại các phần phụ thuộc trạng thái bài sau một thao tác quản trị. */
function refreshPostState() {
  renderAuthorRow();
  renderPostModeration();
  applyCommentPermissions();
  renderComments();
}

/** Ẩn hoặc hiện lại bài (staff), qua hộp thoại xác nhận. */
function changePostStatus(status) {
  const hiding = status === 'hidden';
  openConfirmDialog({
    icon: hiding ? 'eyeOff' : 'eye',
    title: hiding ? t('Ẩn bài viết này?') : t('Hiện lại bài viết này?'),
    subtitle: '“' + state.post.title + '” · ' + (getAuthorLabel(state.author) || ''),
    body: [el('p', { className: 'mod-dialog__text' }, hiding
      ? t('Thành viên thường mở liên kết sẽ gặp trang không tìm thấy. Điều hành viên và Quản trị viên vẫn thấy bài và có thể hiện lại.')
      : t('Bài viết sẽ hiện lại với mọi người như trước khi bị ẩn.'))],
    confirmLabel: hiding ? t('Ẩn bài viết') : t('Hiện lại'),
    confirmIcon: hiding ? 'eyeOff' : 'eye',
    onConfirm: async () => {
      state.post = { ...state.post, ...await setPostStatus(state.post.id, status, { authorId: state.post.author_id, title: state.post.title }) };
      refreshPostState();
    },
  });
}

/** Khoá / mở khoá bình luận (tác giả hoặc staff). */
function toggleCommentsLock(locked) {
  openConfirmDialog({
    icon: locked ? 'lock' : 'unlock',
    title: locked ? t('Khoá bình luận?') : t('Mở khoá bình luận?'),
    subtitle: '“' + state.post.title + '”',
    body: [el('p', { className: 'mod-dialog__text' }, locked
      ? t('Ô viết bình luận được thay bằng thông báo; các bình luận cũ vẫn hiện.')
      : t('Mọi người bình luận lại được trên bài viết này.'))],
    confirmLabel: locked ? t('Khoá bình luận') : t('Mở khoá'),
    confirmIcon: locked ? 'lock' : 'unlock',
    onConfirm: async () => {
      state.post = { ...state.post, ...await setCommentsLocked(state.post.id, locked, { authorId: state.post.author_id }) };
      refreshPostState();
    },
  });
}

/** Xoá bài (xoá mềm): staff ở lại trang để khôi phục được; tác giả quay về Diễn đàn. */
function confirmDeletePost() {
  const staff = isStaff(state.viewer);
  openConfirmDialog({
    icon: 'trash',
    title: t('Xoá bài viết này?'),
    subtitle: '“' + state.post.title + '” · ' + (getAuthorLabel(state.author) || ''),
    body: [el('p', { className: 'mod-dialog__text' }, t('Bài viết và toàn bộ bình luận sẽ không còn hiển thị với mọi người. Điều hành viên và Quản trị viên vẫn có thể khôi phục trong trang quản lý.'))],
    confirmLabel: t('Xoá bài viết'),
    confirmIcon: 'trash',
    onConfirm: async () => {
      await deletePost(state.post.id, { authorId: state.post.author_id, title: state.post.title });
      if (!staff) {
        location.assign(routes.forum);
        return;
      }
      state.deletedAt = new Date().toISOString();
      refreshPostState();
    },
  });
}

/** Khôi phục bài đã xoá (staff). */
function confirmRestorePost() {
  openConfirmDialog({
    icon: 'restore',
    title: t('Khôi phục bài viết?'),
    subtitle: '“' + state.post.title + '”',
    body: [el('p', { className: 'mod-dialog__text' }, t('Bài viết và bình luận hiện lại với mọi người như trước khi bị xoá.'))],
    confirmLabel: t('Khôi phục'),
    confirmIcon: 'restore',
    onConfirm: async () => {
      state.post = { ...state.post, ...await restorePost(state.post.id) };
      state.deletedAt = null;
      refreshPostState();
    },
  });
}

/** Chỉnh sửa bài ngay trên trang (tác giả): ô tiêu đề và nội dung thay cho bài, Lưu gửi PATCH /posts/{id}. */
function startEdit() {
  const article = qs('[data-article]');
  if (qs('[data-edit-form]', article)) {
    return;
  }
  const titleInput = el('input', { id: 'edit-title', className: 'input', type: 'text', maxlength: '255', value: state.post.title, 'aria-describedby': 'post-edit-status' });
  let place = Number.isFinite(state.post.latitude) && Number.isFinite(state.post.longitude)
    ? { latitude: state.post.latitude, longitude: state.post.longitude, name: state.post.place_name || t('Vị trí đã chọn') } : null;
  const editEditor = createRichEditor({ label: t('Nội dung bài viết') });
  editEditor.setHtml(state.post.content || '');
  editEditor.area.setAttribute('aria-describedby', 'post-edit-status');
  const status = el('p', { id: 'post-edit-status', className: 'field__hint', role: 'alert' });
  const save = el('button', { type: 'submit', className: 'btn btn--primary' }, t('Lưu thay đổi'));
  const cancel = el('button', { type: 'button', className: 'btn btn--secondary' }, t('Huỷ'));
  const imageButton = el('button', { type: 'button', className: 'compose-tools__button' }, editorIcon('image', 20), t('Ảnh'));
  const mapButton = el('button', { type: 'button', className: 'compose-tools__button', 'aria-pressed': String(Boolean(place)) }, editorIcon('pin', 20), t('Bản đồ'));
  const placeRow = el('div', { className: 'rich-media' });
  const form = el('form', { className: 'post-edit', 'data-edit-form': '', novalidate: true },
    el('div', { className: 'field' }, el('label', { className: 'field__label', for: 'edit-title' }, t('Tiêu đề')), titleInput),
    el('div', { className: 'field' }, el('span', { className: 'field__label' }, t('Nội dung')), editEditor.root),
    placeRow, el('p', { className: 'field__hint' }, t('Ảnh được chèn trong nội dung bằng link. Bấm Bản đồ để chọn hoặc đổi địa điểm.')), status,
    el('div', { className: 'compose-tools' }, imageButton, mapButton, el('span', { className: 'compose-tools__spacer' }), cancel, save));
  const parts = ['[data-title]', '.post-translate', '[data-body]'].map(selector => qs(selector, article));
  /** Chip và trạng thái nhấn đồng bộ ngay sau chọn hoặc gỡ vị trí. */
  function renderEditPlace() {
    placeRow.replaceChildren(...(place ? [createPlaceChip(place, () => { place = null; renderEditPlace(); })] : []));
    mapButton.setAttribute('aria-pressed', String(Boolean(place)));
  }
  // Thanh dưới tái sử dụng dialog ảnh và bản đồ, giữ caret của editor trước khi mở.
  imageButton.addEventListener('click', async () => {
    editEditor.rememberSelection();
    const image = await openImageDialog();
    if (image && form.isConnected) editEditor.insertImage(image);
  });
  mapButton.addEventListener('click', async () => { const selected = await pickPlace(place); if (selected && form.isConnected) { place = selected; renderEditPlace(); } });
  renderEditPlace();

  /** Đóng biểu mẫu sửa và hiện lại bài. */
  function close() {
    editEditor.destroy();
    form.remove();
    parts.forEach(part => {
      part.hidden = false;
    });
  }

  /** Lưu nội dung cùng địa điểm trong form; chỉ khi người dùng bấm gỡ thì toạ độ mới bị bỏ. */
  async function submit(event) {
    event.preventDefault();
    const validation = validateRichBytes(titleInput.value.trim(), 255, t('Tiêu đề')) || validateRichBytes(editEditor.getHtml(), 100000);
    if (!titleInput.value.trim() || editEditor.isEmpty() || validation) {
      // Gắn lỗi với vùng nhập để trình đọc màn hình đọc được thông báo giới hạn byte hoặc thiếu chữ.
      titleInput.setAttribute('aria-invalid', String(!titleInput.value.trim() || Boolean(validateRichBytes(titleInput.value.trim(), 255))));
      editEditor.area.setAttribute('aria-invalid', String(editEditor.isEmpty() || Boolean(validateRichBytes(editEditor.getHtml(), 100000))));
      status.textContent = validation || t('Vui lòng nhập tiêu đề và nội dung.'); return;
    }
    save.disabled = true;
    form.inert = true;
    save.textContent = t('Đang lưu…');
    try {
      const updated = await updatePost(state.post.id, buildPostEdit(state.post, {
        title: titleInput.value.trim(), content: editEditor.getHtml(), place,
      }));
      state.post = { ...state.post, latitude: null, longitude: null, place_name: null, place: null, ...updated };
      state.translated = null;
      state.showTranslation = false;
      close();
      renderContent();
      void renderPlace();
      qs('[data-breadcrumb-title]').replaceChildren(wrapJapanese(state.post.title));
      document.title = richToPlainText(state.post.title) + ' · Etsubi';
    } catch (error) {
      status.textContent = toVietnameseMessage(error);
      status.classList.add('field__hint--error');
    } finally {
      save.disabled = false;
      form.inert = false;
      save.textContent = t('Lưu thay đổi');
    }
  }

  cancel.addEventListener('click', close);
  // Escape chỉ đóng form khi không có dialog hoặc thanh công cụ con đang xử lý nó.
  form.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); } });
  form.addEventListener('submit', submit);
  parts.forEach(part => {
    part.hidden = true;
  });
  parts[0].before(form);
  titleInput.focus();
}

/* ===== Thích, lưu, chia sẻ ===== */

/** Cập nhật pill thích: số lượt thật từ tổng cảm xúc, trạng thái đã thích của người xem. */
function renderLike() {
  const button = qs('[data-like]');
  button.setAttribute('aria-pressed', String(Boolean(state.myEmoji)));
  qs('[data-like-count]').textContent = state.likeCount ?? '–';
}

/** Bấm thích: thả tim nếu chưa có cảm xúc, bỏ cảm xúc nếu đã có; số đếm chỉ đổi khi API thành công. */
async function toggleLike() {
  if (!await ensureSignedIn()) {
    return;
  }
  const button = qs('[data-like]');
  button.disabled = true;
  try {
    if (state.myEmoji) {
      await removeReaction(state.post.id);
      state.myEmoji = null;
      state.likeCount = Math.max(0, (state.likeCount ?? 1) - 1);
    } else {
      const reaction = await reactToPost(state.post.id, LIKE_EMOJI, { authorId: state.post.author_id, previousEmoji: state.myEmoji });
      state.myEmoji = reaction?.emoji || LIKE_EMOJI;
      state.likeCount = (state.likeCount ?? 0) + 1;
    }
    renderLike();
    showActionStatus('');
  } catch (error) {
    showActionStatus(toVietnameseMessage(error), true);
  } finally {
    button.disabled = false;
  }
}

/** Cập nhật pill lưu bài: "Lưu" hoặc "Đã lưu" kèm aria-pressed. */
function renderBookmark() {
  qs('[data-bookmark]').setAttribute('aria-pressed', String(state.bookmarked));
  qs('[data-bookmark-label]').textContent = state.bookmarked ? t('Đã lưu') : t('Lưu');
}

/** Bấm lưu: gọi POST hoặc DELETE /posts/{id}/bookmark rồi đổi trạng thái. */
async function toggleBookmark() {
  if (!await ensureSignedIn()) {
    return;
  }
  const button = qs('[data-bookmark]');
  button.disabled = true;
  try {
    if (state.bookmarked) {
      await unbookmarkPost(state.post.id);
    } else {
      await bookmarkPost(state.post.id);
    }
    state.bookmarked = !state.bookmarked;
    renderBookmark();
    showActionStatus(state.bookmarked ? t('Đã lưu bài viết.') : t('Đã bỏ lưu bài viết.'));
  } catch (error) {
    showActionStatus(toVietnameseMessage(error), true);
  } finally {
    button.disabled = false;
  }
}

/** Chia sẻ: dùng bảng chia sẻ của thiết bị nếu có, nếu không thì sao chép liên kết. */
async function sharePost() {
  const url = location.origin + routes.post(state.post.id);
  try {
    if (navigator.share) {
      await navigator.share({ title: richToPlainText(state.post.title), text: richToPlainText(state.post.content).slice(0, 200), url });
      return;
    }
    await navigator.clipboard.writeText(url);
    showActionStatus(t('Đã sao chép liên kết bài viết.'));
  } catch (error) {
    // Người dùng tự đóng bảng chia sẻ thì không cần báo lỗi.
    if (error?.name !== 'AbortError') {
      showActionStatus(t('Không sao chép được, hãy sao chép địa chỉ trên thanh trình duyệt.'), true);
    }
  }
}

/* ===== Sidebar ===== */

/** Thẻ "Về tác giả": tên, cờ, giới thiệu, số bài và người theo dõi thật, nút theo dõi. */
function renderSideAuthor() {
  const { author, viewer } = state;
  const body = qs('[data-side-author]');
  if (!author) {
    body.replaceChildren(el('p', { className: 'post-side-card__note' }, t('Chưa tải được thông tin tác giả.')));
    return;
  }
  const stats = el('dl', { className: 'post-side-author__stats' },
    el('div', { className: 'post-side-author__stat' }, el('dt', {}, t('Bài viết')), el('dd', { 'data-stat-posts': '' }, state.postCount ?? '–')),
    el('div', { className: 'post-side-author__stat' }, el('dt', {}, t('Người theo dõi')), el('dd', { 'data-stat-followers': '' }, state.followerCount ?? '–')));
  let action;
  if (viewer && viewer.id === author.id) {
    // Bài của chính mình: thay nút theo dõi bằng lối tắt tới Cài đặt để chỉnh sửa hồ sơ.
    action = el('a', { className: 'btn btn--secondary btn--block post-side-author__action', href: routes.settings }, t('Chỉnh sửa hồ sơ'));
  } else {
    action = el('button', {
      type: 'button',
      className: 'btn btn--block post-side-author__action ' + (state.following ? 'btn--secondary' : 'btn--primary'),
      'aria-pressed': String(state.following),
      'data-follow': '',
    }, state.following ? t('Đang theo dõi') : t('+  Theo dõi'));
    action.addEventListener('click', toggleFollow);
  }
  body.replaceChildren(
    el('p', { className: 'post-side-author__name' }, wrapJapanese(getAuthorLabel(author)), createFlag(author.native, true)),
    el('p', { className: 'post-side-author__handle' }, getAuthorHandle(author)),
    author.bio
      ? el('p', { className: 'post-side-author__bio' }, wrapJapanese(author.bio))
      : el('p', { className: 'post-side-author__bio post-side-author__bio--empty' }, t('Tác giả chưa viết giới thiệu.')),
    el('hr', { className: 'post-divider' }),
    stats,
    el('hr', { className: 'post-divider' }),
    action);
}

/** Bấm theo dõi/bỏ theo dõi tác giả; số người theo dõi chỉ đổi khi API thành công. */
async function toggleFollow(event) {
  // Lấy nút trước lệnh await: sau khi sự kiện kết thúc, event.currentTarget trở thành null.
  const button = event.currentTarget;
  if (!await ensureSignedIn()) {
    return;
  }
  button.disabled = true;
  try {
    if (state.following) {
      await unfollowUser(state.author.id);
      state.followerCount = Math.max(0, (state.followerCount ?? 1) - 1);
    } else {
      await followUser(state.author.id);
      state.followerCount = (state.followerCount ?? 0) + 1;
    }
    state.following = !state.following;
    renderSideAuthor();
    qs('[data-follow]')?.focus();
  } catch (error) {
    button.disabled = false;
    showActionStatus(toVietnameseMessage(error), true);
  }
}

// Giữ tham chiếu map để dọn khi renderPlace được gọi lại sau thay đổi bài.
let readingMap = null;
let placeVersion = 0;

/** Bản đồ thật không tương tác; không bịa giờ mở cửa hoặc số điện thoại. */
async function renderPlace() {
  const current = ++placeVersion;
  readingMap?.destroy(); readingMap = null;
  const { post } = state;
  const card = qs('[data-side-place-card]');
  const hasLocation = Number.isFinite(post.latitude) && Number.isFinite(post.longitude);
  card.hidden = !hasLocation;
  if (!hasLocation) return;
  const mapsUrl = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(post.latitude + ',' + post.longitude);
  const place = getPostPlace(post);
  const name = el('p', { className: 'post-place__name' }, place?.name ? wrapJapanese(place.name) : placeholder('u-placeholder-bar--title'));
  const address = el('p', { className: 'post-place__line' }, place?.address ? wrapJapanese(place.address) : placeholder());
  const map = el('div', { className: 'place-map post-map__canvas', 'aria-label': t('Bản đồ địa điểm văn hóa') });
  qs('[data-side-place]').replaceChildren(
    el('div', { className: 'post-map' }, map,
      el('a', { className: 'post-map__open', href: mapsUrl, target: '_blank', rel: 'noopener noreferrer' }, t('Mở trong Maps ↗'))),
    el('div', { className: 'post-place' }, name, address),
    el('a', { className: 'post-place__link', href: mapsUrl, target: '_blank', rel: 'noopener noreferrer' }, t('Xem trên Google Maps ↗')));
  // Map và reverse độc lập; lỗi dịch vụ ngoài chỉ giữ placeholder và liên kết Maps.
  void createPlaceMap(map, { latitude: post.latitude, longitude: post.longitude, zoom: 16, interactive: false }).then(view => {
    if (current !== placeVersion) { view.destroy(); return; }
    readingMap = view;
    view.resize();
  }).catch(() => { map.textContent = t('Không tải được bản đồ.'); });
  try {
    const reverse = await reversePlace(post.latitude, post.longitude);
    if (current !== placeVersion || !reverse) return;
    if (!place?.name) name.replaceChildren(wrapJapanese(reverse.name));
    if (!place?.address && reverse.address) address.replaceChildren(wrapJapanese(reverse.address));
  } catch {
    // Giữ thanh xám trung tính nếu không tra được tên hoặc địa chỉ.
  }
}

/** Một dòng bài liên quan: ô kanji theo tag, tiêu đề hai dòng và dòng phụ số bình luận · chủ đề. */
function createRelatedItem(item) {
  const thumb = el('span', {
    className: 'post-related__thumb' + (item ? '' : ' post-related__thumb--placeholder'),
    'aria-hidden': 'true',
    lang: 'ja',
  }, TAG_KANJI[item?.tag?.name] || '越');
  const text = el('div', { className: 'post-related__text' });
  if (item) {
    text.append(el('a', { className: 'post-related__title', href: routes.post(item.id) }, wrapJapanese(item.title)),
      el('p', { className: 'post-related__meta' },
        t('{count} bình luận', { count: Number.isFinite(item.comment_count) ? item.comment_count : '–' }),
        item.tag ? wrapJapanese(' · ' + item.tag.name) : null));
  } else {
    text.append(placeholder('u-placeholder-bar--title'), placeholder('u-placeholder-bar--short'));
  }
  return el('div', { className: 'post-related__item' }, thumb, text);
}

/** Thẻ "Bài viết liên quan": bài thật cùng chủ đề; không có bài nào thì báo rõ. */
async function loadRelated() {
  const box = qs('[data-side-related]');
  box.replaceChildren(createRelatedItem(null), createRelatedItem(null), createRelatedItem(null));
  try {
    const items = await getRelatedPosts(state.post, state.tags);
    box.replaceChildren(...(items.length ? items.map(createRelatedItem)
      : [el('p', { className: 'post-side-card__note' }, t('Chưa có bài viết cùng chủ đề.'))]));
  } catch {
    box.replaceChildren(el('p', { className: 'post-side-card__note' }, t('Chưa tải được bài viết liên quan.')));
  }
}

/** Thẻ "Chủ đề liên quan": tag thật của bài, mỗi tag mở trang tìm kiếm với tag đó. */
function renderTopics() {
  const box = qs('[data-side-topics]');
  if (!state.tags.length) {
    box.replaceChildren(el('p', { className: 'post-side-card__note' }, t('Bài viết chưa gắn chủ đề.')));
    return;
  }
  box.replaceChildren(...state.tags.map(tag => el('a', {
    className: 'post-topic',
    href: searchUrl({ tags: [tag.name] }),
  }, wrapJapanese('#' + tag.name))));
}

/* ===== Khởi tạo ===== */

/** Bài không tồn tại hoặc thiếu id: thay khung bài bằng thông báo và lối quay về Diễn đàn. */
function showNotFound(message) {
  const article = qs('[data-article]');
  article.setAttribute('aria-busy', 'false');
  article.replaceChildren(
    el('h1', { className: 't-display post-article__title' }, t('Không tìm thấy bài viết')),
    el('p', { className: 'post-body__empty' }, message),
    el('a', { className: 'btn btn--primary', href: routes.forum }, t('Về Diễn đàn')));
  qs('[data-breadcrumb-title]').textContent = t('Không tìm thấy');
  document.title = t('Không tìm thấy bài viết · Etsubi');
  qs('.post-sidebar').hidden = true;
}

/** Tải các phần cần đăng nhập: cảm xúc của mình, trạng thái lưu và theo dõi. */
async function loadViewerState() {
  if (!state.viewer) {
    return;
  }
  try {
    state.myEmoji = (await getMyReaction(state.post.id))?.emoji || null;
    renderLike();
    state.bookmarked = await isPostBookmarked(state.post.id);
    renderBookmark();
    if (state.author && state.author.id !== state.viewer.id) {
      state.following = await isFollowing(state.author.id);
      renderSideAuthor();
    }
  } catch {
    // Lỗi đọc trạng thái phụ không chặn việc đọc bài; nút vẫn hoạt động khi bấm.
  }
}

/** Tải số bài và số người theo dõi thật của tác giả cho thẻ "Về tác giả". */
async function loadAuthorStats() {
  if (!state.author) {
    return;
  }
  try {
    state.postCount = (await listUserPosts(state.author.id) || []).length;
    state.followerCount = (await listFollowers(state.author.id) || []).length;
  } catch {
    // Không lấy được thì giữ "–", không đoán số.
  }
  renderSideAuthor();
}

/** Trình tự tải trang: bài → tác giả, tag → nội dung → trạng thái người xem → thảo luận → sidebar. */
async function initialize() {
  mountPetals();
  if (!postId) {
    showNotFound(t('Đường dẫn thiếu mã bài viết.'));
    return;
  }
  try {
    state.post = await getPost(postId);
  } catch (error) {
    // Bài bị ẩn hoặc đã xoá: staff đọc qua /manage nếu backend đã hỗ trợ (CẦN BACKEND, xem services/api/manage.js).
    const viewer = error.status === 404 ? await fetchCurrentUser().catch(() => null) : null;
    const staffPost = isStaff(viewer) ? await getPostForStaff(postId).catch(() => null) : null;
    if (staffPost) {
      state.post = staffPost;
      state.deletedAt = staffPost.deleted_at || null;
    } else {
      showNotFound(error.status === 404 || error.status === 400
        ? t('Bài viết có thể đã bị xoá, bị ẩn hoặc đường dẫn không đúng.') : toVietnameseMessage(error));
      return;
    }
  }
  const { post } = state;
  document.title = richToPlainText(post.title) + ' · Etsubi';
  qs('[data-breadcrumb-title]').replaceChildren(wrapJapanese(post.title));
  qs('[data-article]').setAttribute('aria-busy', 'false');
  renderContent();
  renderPlace();
  applyCommentPermissions();
  // Bật các nút sau khi đã có bài để không gửi thao tác cho bài chưa xác định.
  for (const selector of ['[data-translate]', '[data-like]', '[data-bookmark]', '[data-share]']) {
    qs(selector).disabled = false;
  }

  // Phiên người xem được tải song song với tác giả; hàng đợi trong client.js giữ đúng giới hạn tốc độ.
  const [viewer, author, tags, summary] = await Promise.all([
    fetchCurrentUser().catch(() => null),
    getUser(post.author_id).catch(() => null),
    getPostTags(post.id).catch(() => []),
    getReactionSummary(post.id).catch(() => null),
  ]);
  state.viewer = viewer;
  state.author = author;
  state.tags = tags || [];
  state.likeCount = Array.isArray(summary) ? summary.reduce((total, item) => total + (Number(item.count) || 0), 0) : null;
  renderAuthorRow();
  renderPostModeration();
  renderLike();
  renderBookmark();
  renderSideAuthor();
  renderTopics();
  applyCommentPermissions();

  // Từ Trang chủ có thể mở thẳng bản dịch bằng tham số translate=1.
  if (new URLSearchParams(location.search).get('translate') === '1' && viewer) {
    toggleTranslation();
  }
  await loadViewerState();
  await loadComments();
  await loadAuthorStats();
  await loadRelated();
}

/** Khởi tạo thảo luận trước khi bắt đầu tải bài và gắn các thao tác của bài. */
const { applyCommentPermissions, renderComments, loadComments } = createDiscussion({
  state, placeholder, ensureSignedIn, fillAvatar, showActionStatus,
  setLikeDisabled: muted => { qs('[data-like]').disabled = muted; },
});

// Gắn sự kiện một lần cho các điều khiển tĩnh trong HTML.
qs('[data-translate]').addEventListener('click', toggleTranslation);
qs('[data-like]').addEventListener('click', toggleLike);
qs('[data-bookmark]').addEventListener('click', toggleBookmark);
qs('[data-share]').addEventListener('click', sharePost);
initialize().catch(error => showPageError(toVietnameseMessage(error)));
