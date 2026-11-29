/** Hiển thị tiêu đề và số kết quả đã tải của trang tìm kiếm. */
import { el, qs } from '/utils/dom.js';
import { wrapJapanese } from '/utils/text.js';
import { t } from '/utils/i18n.js';

// Ký tự riêng đánh dấu chỗ chèn phần tử HTML vào giữa câu đã dịch.
const SLOT = '\uE000';

/** Cập nhật h1 với số đã tải, không giả định API trả tổng số; dấu cộng báo còn có thể tải trang tiếp. */
export function renderSearchHeading({ submitted, postCount, hasMore, loading }) {
  const title = qs('[data-search-title]');
  const description = qs('[data-search-description]');
  const active = Boolean(submitted.q || submitted.tags.length);
  qs('[data-sort-container]').hidden = !active;
  qs('[data-search-filters]').hidden = !active;
  qs('[data-search-heading]').classList.toggle('is-submitted', active);
  title.replaceChildren();
  description.replaceChildren();
  if (!active) {
    title.append(t('Tìm kiếm trên Etsubi'));
    description.append(t('Nhập từ khoá hoặc #tag rồi nhấn Enter / bấm “Tìm kiếm”.'));
    return;
  }
  const total = String(postCount) + (hasMore ? '+' : '');
  if (loading && !postCount) {
    title.append(t('Đang tìm kiếm…'));
  } else if (submitted.q) {
    appendSentence(title, t('{count} kết quả cho “{query}”', { count: total, query: SLOT }),
      el('span', { className: 'search-heading__query' }, wrapJapanese(submitted.q)));
  } else {
    appendSentence(title, t('{count} bài viết có tag {tags}', { count: total, tags: SLOT }),
      el('span', { className: 'search-heading__query' }, submitted.tags.map(prefixedTag).join(', ')));
  }
  if (submitted.tags.length) {
    // Danh sách tag là phần tử riêng nằm giữa câu đã dịch.
    const tagList = document.createDocumentFragment();
    for (let index = 0; index < submitted.tags.length; index += 1) {
      if (index) {
        tagList.append(' + ');
      }
      tagList.append(el('span', { className: 'search-heading__query' }, '#' + submitted.tags[index]));
    }
    appendSentence(description, t('Lọc theo {tags} · khớp tất cả tag', { tags: SLOT }), tagList);
  }
}

/** Ghép câu đã dịch với một phần tử: chữ trước và sau vị trí SLOT giữ nguyên thứ tự của từng ngôn ngữ. */
function appendSentence(target, sentence, node) {
  const [before, after = ''] = sentence.split(SLOT);
  if (before) {
    target.append(before);
  }
  target.append(node);
  if (after) {
    target.append(after);
  }
}

/** Thêm dấu thăng khi mô tả danh sách tag trong h1. */
function prefixedTag(name) {
  return '#' + name;
}
