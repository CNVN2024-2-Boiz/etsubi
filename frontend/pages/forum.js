/** Trang Diễn đàn (Figma 1:1587): ô viết bài, bốn tab bảng tin và danh sách PostCard dùng chung với Trang chủ. */
import { createComposer } from '/pages/forum/composer.js';
import { mountHeader } from '/components/header/header.js';
import { mountFooter } from '/components/footer/footer.js';
import { createFeedPostCard } from '/components/postcard/PostCard.js';
import { listPosts, listFollowingFeed, listQuestionPosts, getPostTags, getPostStats } from '/services/api/posts.js';
import { backendSupports } from '/services/api/capabilities.js';
import { getReactionSummary } from '/services/api/reactions.js';
import { bookmarkPost, unbookmarkPost, getBookmarkState } from '/services/api/bookmarks.js';
import { getUser } from '/services/api/users.js';
import { listTags } from '/services/api/tags.js';
import { readStorage } from '/services/api/client.js';
import { fetchCurrentUser, getCachedUser, requireAuth } from '/utils/auth.js';
import { el, qs, qsa } from '/utils/dom.js';
import { toVietnameseMessage } from '/utils/errors.js';
import { routes, withRedirect } from '/utils/routes.js';
import { t } from '/utils/i18n.js';

// Header có tab Diễn đàn đang chọn và ô tìm kiếm trong suốt như Figma; footer đầy đủ.
mountHeader(qs('[data-component="header"]'), { active: 'forum', searchForm: true });
mountFooter();

// Tab Mới nhất tải từng trang 10 bài; tab Phổ biến hiện cả danh sách ghép tối đa 15 bài, không có trang tiếp theo.
const PAGE_SIZE = 10;
const feedList = qs('[data-feed-list]');
const feedStatus = qs('[data-feed-status]');
const errorBox = qs('[data-forum-error]');
const moreBox = qs('[data-feed-more]');
const moreButton = qs('[data-feed-more-button]');
const bookmarkStates = new Map();
let user = getCachedUser();
let selectedFeed = 'newest';
let feedVersion = 0;
let feedOffset = 0;
let feedController = null;

/* ===== Tiện ích ===== */

/** Báo lỗi tiếng Việt trong vùng alert chung, không dùng alert() của trình duyệt. */
function showError(error) {
  errorBox.textContent = toVietnameseMessage(error);
  errorBox.hidden = false;
}

/** Thanh chờ tĩnh, không giả dữ liệu, không hoạt ảnh. */
function placeholder(short = false) {
  return el('span', { className: 'u-placeholder-bar' + (short ? ' u-placeholder-bar--short' : ''), 'aria-hidden': 'true' });
}

/** Ngôn ngữ người xem: hồ sơ đăng nhập, rồi lựa chọn ở header, mặc định tiếng Việt. */
function viewerLanguage() {
  return getCachedUser()?.language || readStorage('etsubi_lang') || 'vi';
}

/** Mười cánh hoa tĩnh hai bên lề; vị trí nằm trong token CSS, kích thước nằm trong file SVG. */
function mountPetals() {
  const files = [1, 3, 5, 1, 3, 11, 2, 6, 4, 12];
  const layer = qs('[data-petals]');
  files.forEach((file, index) => {
    layer.append(el('img', {
      className: 'forum-petal forum-petal--' + (index + 1),
      src: '/assets/illustrations/sakura-' + file + '.svg',
      alt: '',
    }));
  });
}

/* ===== Bảng tin ===== */

/** Thẻ chờ tải giữ chiều cao bảng tin, không spinner hay shimmer. */
function createFeedPlaceholder() {
  return el('div', { className: 'postcard postcard--feed forum-feed__placeholder', 'aria-hidden': 'true' },
    el('div', { className: 'postcard-feed__user' },
      el('span', { className: 'avatar postcard-feed__avatar postcard-feed__avatar--placeholder' }),
      el('div', { className: 'postcard-feed__identity' }, placeholder(true), placeholder(true))),
    placeholder(), placeholder(), placeholder(true));
}

/** Liên kết đăng nhập quay lại đúng trang Diễn đàn. */
function loginLink() {
  return el('a', { className: 'btn btn--secondary btn--sm', href: withRedirect(routes.login, location.pathname + location.search) }, t('Đăng nhập'));
}

/** Thay bảng tin bằng một thông báo (rỗng, chưa hỗ trợ, cần đăng nhập). */
function showFeedInfo(message, needsLogin = false) {
  feedList.replaceChildren(el('div', { className: 'forum-feed__info' }, el('p', {}, message), needsLogin ? loginLink() : null));
  feedList.setAttribute('aria-busy', 'false');
  feedStatus.textContent = message;
  moreBox.hidden = true;
}

/** Lưu hoặc bỏ lưu thật; nhớ trạng thái để thẻ dựng lại không quay về trạng thái cũ. */
async function handleBookmark(postId, saved) {
  errorBox.hidden = true;
  try {
    if (!await requireAuth()) {
      return null;
    }
    if (saved === true) {
      await unbookmarkPost(postId);
    } else {
      await bookmarkPost(postId);
    }
    bookmarkStates.set(postId, saved !== true);
    return saved !== true;
  } catch (error) {
    showError(error);
    return null;
  }
}

/** Dựng thẻ PostCard dùng chung (component của Trang chủ) từ dữ liệu đã có. */
function feedCard(post, author, postTags = [], stats = null, bookmarked = null) {
  return createFeedPostCard(post, {
    author,
    tags: postTags,
    stats,
    viewerLanguage: viewerLanguage(),
    bookmarked: bookmarkStates.has(post.id) ? bookmarkStates.get(post.id) : bookmarked,
    onBookmark: handleBookmark,
  });
}

/** Bổ sung tác giả, tag và số lượt thích cho từng bài lần lượt (không gửi dồn để tránh vượt giới hạn của máy chủ). */
async function enrichFeed(posts, version) {
  for (const post of posts) {
    if (version !== feedVersion) {
      return;
    }
    let author = post.author;
    let postTags = post.tags || [];
    let stats = await getPostStats(post.id, post);
    const bookmarked = await getBookmarkState(post);
    try {
      author = await getUser(post.author_id);
      postTags = await getPostTags(post.id);
      const summary = await getReactionSummary(post.id);
      if (Array.isArray(summary)) {
        const count = summary.reduce((total, reaction) => total + (Number(reaction.count) || 0), 0);
        stats = { ...stats, like_count: count };
      }
    } catch (error) {
      // Lỗi của danh sách cũ không hiện lên danh sách người dùng vừa chọn.
      if (version === feedVersion) {
        showError(error);
      }
    }
    if (version !== feedVersion) {
      return;
    }
    const target = Array.from(feedList.children).find(card => card.dataset.postId === String(post.id));
    // Không thay thẻ đang giữ focus, chờ focus rời đi rồi mới cập nhật để không mất vị trí bàn phím.
    if (target?.contains(document.activeElement)) {
      /** Cập nhật thẻ khi focus đã rời khỏi thẻ. */
      function updateAfterFocusLeaves(event) {
        if (!target.contains(event.relatedTarget)) {
          target.removeEventListener('focusout', updateAfterFocusLeaves);
          if (version === feedVersion && target.isConnected) {
            target.replaceWith(feedCard(post, author, postTags, stats, bookmarked));
          }
        }
      }
      target.addEventListener('focusout', updateAfterFocusLeaves);
    } else {
      target?.replaceWith(feedCard(post, author, postTags, stats, bookmarked));
    }
  }
}

/** Lấy bài theo endpoint của từng tab; chỉ tab Mới nhất gửi tham số phân trang. */
async function fetchPage(offset, signal) {
  if (selectedFeed === 'following') {
    return listFollowingFeed({ signal });
  }
  // Hỏi đáp dùng endpoint mới thay cho việc tải danh mục và tìm mã tag question.
  if (selectedFeed === 'question') {
    return listQuestionPosts({ signal });
  }
  return listPosts({
    limit: PAGE_SIZE,
    offset,
    sort: selectedFeed === 'popular' ? 'popular' : 'newest',
    lang: backendSupports.autoTranslateFeed ? viewerLanguage() : undefined,
    signal,
  });
}

/** Tải lại bảng tin từ đầu; khách xem tab theo dõi vẫn nhận lời mời đăng nhập. */
async function loadFeed() {
  const version = ++feedVersion;
  feedController?.abort();
  feedController = new AbortController();
  const { signal } = feedController;
  feedOffset = 0;
  moreBox.hidden = true;
  feedList.setAttribute('aria-busy', 'true');
  feedStatus.textContent = t('Đang tải bài viết…');
  feedList.replaceChildren(createFeedPlaceholder(), createFeedPlaceholder(), createFeedPlaceholder());
  try {
    // Không gọi endpoint cần JWT nếu chưa có hồ sơ đăng nhập.
    if (selectedFeed === 'following' && !user) {
      showFeedInfo(t('Đăng nhập để xem bài từ những người bạn theo dõi.'), true);
      return;
    }
    const posts = await fetchPage(0, signal);
    if (version !== feedVersion) {
      return;
    }
    // Service trả null nghĩa là máy chủ chưa hỗ trợ bảng tin này: báo trung tính, không hiện lỗi.
    if (posts === null) {
      showFeedInfo(t('Bảng tin theo dõi sẽ có khi máy chủ hỗ trợ.'));
      return;
    }
    if (!posts?.length) {
      showFeedInfo(selectedFeed === 'following' ? t('Bạn chưa theo dõi ai hoặc họ chưa đăng bài.')
        : selectedFeed === 'question' ? t('Chưa có bài hỏi đáp nào.') : t('Chưa có bài viết nào. Hãy là người đầu tiên chia sẻ!'));
      return;
    }
    feedOffset = posts.length;
    feedList.replaceChildren(...posts.map(post => feedCard(post, post.author, post.tags)));
    feedList.setAttribute('aria-busy', 'false');
    feedStatus.textContent = t('Đã tải {count} bài viết.', { count: posts.length });
    // Endpoint riêng trả toàn bộ danh sách cho Diễn đàn; chỉ tab Mới nhất có nút tải thêm.
    moreBox.hidden = selectedFeed !== 'newest' || posts.length < PAGE_SIZE;
    await enrichFeed(posts, version);
  } catch (error) {
    if (version !== feedVersion || signal.aborted) {
      return;
    }
    const retry = el('button', { type: 'button', className: 'btn btn--secondary btn--sm' }, t('Thử lại'));
    retry.addEventListener('click', loadFeed);
    feedList.replaceChildren(el('div', { className: 'alert alert--error forum-feed__info', role: 'alert' },
      el('p', {}, toVietnameseMessage(error)), retry));
    feedStatus.textContent = t('Không tải được bài viết.');
    feedList.setAttribute('aria-busy', 'false');
  }
}

/** Nút "Tải thêm bài viết": nối trang tiếp theo vào cuối danh sách. */
async function loadMore() {
  // Các tab dùng endpoint riêng không phân trang nên không yêu cầu trang kế tiếp.
  if (selectedFeed !== 'newest') {
    return;
  }
  const version = feedVersion;
  moreButton.disabled = true;
  moreButton.textContent = t('Đang tải…');
  try {
    const posts = await fetchPage(feedOffset, feedController?.signal);
    if (version !== feedVersion) {
      return;
    }
    const fresh = (posts || []).filter(post => !feedList.querySelector('[data-post-id="' + CSS.escape(String(post.id)) + '"]'));
    feedOffset += posts?.length || 0;
    feedList.append(...fresh.map(post => feedCard(post, post.author, post.tags)));
    feedStatus.textContent = t('Đã tải thêm {count} bài viết.', { count: fresh.length });
    moreBox.hidden = !posts || posts.length < PAGE_SIZE;
    await enrichFeed(fresh, version);
  } catch (error) {
    showError(error);
  } finally {
    moreButton.disabled = false;
    moreButton.textContent = t('Tải thêm bài viết');
  }
}

/** Chọn tab, cập nhật ARIA (roving tabindex) rồi tải lại bảng tin. */
function activateTab(tab) {
  selectedFeed = tab.dataset.feedTab;
  for (const candidate of qsa('[data-feed-tab]')) {
    const active = candidate === tab;
    candidate.classList.toggle('is-active', active);
    candidate.setAttribute('aria-selected', String(active));
    candidate.tabIndex = active ? 0 : -1;
  }
  feedList.setAttribute('aria-labelledby', tab.id);
  void loadFeed();
}

/** Bấm một tab khác tab hiện tại thì kích hoạt nó. */
function handleTabClick(event) {
  const tab = event.target.closest('[data-feed-tab]');
  if (tab && tab.dataset.feedTab !== selectedFeed) {
    activateTab(tab);
  }
}

/** Mũi tên trái/phải, Home, End chuyển tab theo mẫu bàn phím của tablist. */
function handleTabKey(event) {
  const tab = event.target.closest('[data-feed-tab]');
  if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    return;
  }
  event.preventDefault();
  const allTabs = qsa('[data-feed-tab]');
  const current = allTabs.indexOf(tab);
  let next = event.key === 'ArrowLeft' ? (current + allTabs.length - 1) % allTabs.length : (current + 1) % allTabs.length;
  if (event.key === 'Home') {
    next = 0;
  } else if (event.key === 'End') {
    next = allTabs.length - 1;
  }
  allTabs[next].focus();
  activateTab(allTabs[next]);
}

/* ===== Khởi tạo ===== */

/** Tải phiên, danh mục tag, rồi bảng tin; ?compose=1 (nút "Đăng bài" ở Trang chủ) mở sẵn ô viết. */
async function initialize() {
  mountPetals();
  user = await fetchCurrentUser();
  composer.setViewer(user);
  let tags = [];
  try {
    tags = await listTags() || [];
  } catch (error) {
    showError(error);
  }
  // Danh mục tải xong phải cập nhật cả form đã được người dùng mở trong lúc chờ API.
  composer.setTags(tags);
  if (new URLSearchParams(location.search).get('compose') === '1') {
    if (user) {
      // Mở trực tiếp vì sự kiện focus không chạy khi cửa sổ trình duyệt chưa được chọn.
      composer.open();
    } else {
      composer.goToLogin();
      return;
    }
  }
  await loadFeed();
}

/** Rời trang thì dừng các yêu cầu bổ sung còn dở. */
function leavePage(event) {
  if (!event.persisted) {
    feedVersion += 1;
    feedController?.abort();
    // Ngừng quan sát khi rời hẳn trang; trang trong bộ nhớ quay lại vẫn giữ observer đang dùng.
    composer.disconnect();
  }
}

// Khi đăng thành công, quay về tab mới nhất để bài mới xuất hiện trong bảng tin.
const composer = createComposer({
  initialUser: user,
  onPublished: () => activateTab(qs('[data-feed-tab="newest"]')),
});

// Gắn sự kiện một lần cho các điều khiển tĩnh trong HTML.
qs('[data-feed-tabs]').addEventListener('click', handleTabClick);
qs('[data-feed-tabs]').addEventListener('keydown', handleTabKey);
moreButton.addEventListener('click', loadMore);
window.addEventListener('pagehide', leavePage);
void initialize();
