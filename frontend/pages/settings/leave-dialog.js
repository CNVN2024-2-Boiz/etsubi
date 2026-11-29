/** Hộp thoại xác nhận và các điểm chặn điều hướng của trang Cài đặt. */
import { registerLeaveGuard, confirmLeave } from '/utils/leave-guard.js';
import { qs, qsa } from '/utils/dom.js';
import { t } from '/utils/i18n.js';

/** Dùng một quyết định chung cho liên kết, nút đăng xuất và cảnh báo tải lại. */
export function createSettingsLeaveGuard({ sections, dirtySections }) {
  const leaveDialog = qs('[data-leave-dialog]');
  let leaving = false;
  let leaveChoice = null;
  let leaveOrigin = null;
  let pendingLeave = null;

  /** Mở một câu hỏi cho danh sách mục thực sự đang sửa, mặc định giữ dữ liệu và focus nút Ở lại. */
  function askToLeave() {
    const dirty = dirtySections();
    if (leaving || !dirty.length) {
      return Promise.resolve(true);
    }
    if (pendingLeave) {
      return pendingLeave;
    }
    const names = dirty.map(section => '“' + sections[section].label + '”').join(', ');
    qs('[data-leave-description]').textContent = dirty.length === 1
      ? t('Mục {names} còn thay đổi chưa được lưu. Nếu rời trang bây giờ, những thay đổi này sẽ mất.', { names })
      : t('Các mục {names} còn thay đổi chưa được lưu. Nếu rời trang bây giờ, những thay đổi này sẽ mất.', { names });
    leaveOrigin = document.activeElement;
    pendingLeave = new Promise(function waitForLeaveChoice(resolve) {
      leaveChoice = resolve;
    });
    leaveDialog.returnValue = 'stay';
    leaveDialog.showModal();
    qs('[data-leave-stay]').focus();
    return pendingLeave;
  }

  /** Nếu lần lưu vừa dựng lại header, tìm link mới cùng đích hoặc avatar hiện tại thay vì focus nút đã bị tháo. */
  function restoreLeaveFocus() {
    let target = leaveOrigin?.isConnected && !leaveOrigin.disabled ? leaveOrigin : null;
    if (!target && leaveOrigin?.tagName === 'A') {
      const header = qs('[data-component="header"]');
      target = qsa('a[href]', header).find(link => link.href === leaveOrigin.href && link.getClientRects().length);
    }
    const fallback = qs('[data-avatar-button]') || qs('[data-route="home"]');
    (target || fallback)?.focus({ preventScroll: true });
  }

  /** Chỉ lựa chọn bỏ thay đổi tắt beforeunload; đóng, Escape và nút Ở lại đều giữ guard hoạt động. */
  function finishLeaveChoice() {
    // Chỉ xử lý một lần cho mỗi câu hỏi: nút bấm gọi trực tiếp, sự kiện close đến sau sẽ dừng ở đây.
    if (!leaveChoice) {
      return;
    }
    const allowed = leaveDialog.returnValue === 'discard';
    if (allowed) {
      leaving = true;
    } else {
      restoreLeaveFocus();
    }
    const resolve = leaveChoice;
    pendingLeave = null;
    leaveChoice = null;
    leaveOrigin = null;
    resolve?.(allowed);
  }

  /** Nút đóng và nút Ở lại dùng cùng kết quả, không để giá trị dialog của lần hỏi trước ảnh hưởng. */
  function stayOnPage() {
    leaveDialog.close('stay');
    // Không chờ sự kiện close: có trình duyệt phát close trễ hoặc không phát khi tab không vẽ,
    // khiến Promise treo và nút Đăng xuất bị khoá; close vẫn được nghe làm đường dự phòng.
    finishLeaveChoice();
  }

  /** Escape dùng hành vi ở lại rõ ràng, để sự kiện close xử lý Promise và trả focus một lần. */
  function cancelLeaveDialog(event) {
    event.preventDefault();
    stayOnPage();
  }

  /** Nút bỏ thay đổi chỉ đóng với kết quả cho phép; nơi gọi guard sẽ thực hiện điều hướng hoặc đăng xuất. */
  function discardAndLeave() {
    leaveDialog.close('discard');
    // Trả kết quả ngay như nút Ở lại, không phụ thuộc thời điểm sự kiện close.
    finishLeaveChoice();
  }

  /** Bắt mọi link cùng nguồn ở pha capture; giữ nguyên thao tác mở tab mới, tải file và neo trong trang. */
  async function guardNavigationClick(event) {
    const link = event.target.closest?.('a[href]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey
      || event.shiftKey || event.altKey || link.hasAttribute('download')
      || (link.target && link.target.toLowerCase() !== '_self') || leaving || !dirtySections().length) {
      return;
    }
    // Chuông desktop là nút mở panel tại chỗ; chỉ chuông mobile mới thực sự dẫn sang trang thông báo.
    if (link.getAttribute('role') === 'button' && link.hasAttribute('aria-haspopup')) {
      return;
    }
    let target;
    try {
      target = new URL(link.href, location.href);
    } catch {
      return;
    }
    if (target.origin !== location.origin || !['http:', 'https:'].includes(target.protocol)) {
      return;
    }
    if (target.pathname === location.pathname && target.search === location.search
      && (target.hash || location.hash || link.getAttribute('href').startsWith('#'))) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    // Ghi nhận link kể cả khi chuột không tự focus nó trên một số trình duyệt.
    const confirmation = confirmLeave();
    leaveOrigin = link;
    if (await confirmation) {
      location.assign(target.href);
    }
  }

  /** Trình duyệt tự hiển thị lời hỏi khi tải lại, đóng tab hoặc gõ URL và vẫn còn dữ liệu chưa lưu. */
  function guardBeforeUnload(event) {
    if (!leaving && dirtySections().length) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  /** Trang được khôi phục từ bộ nhớ điều hướng phải hỏi lại nếu người dùng tiếp tục sửa rồi rời đi. */
  function restoreLeaveGuard() {
    leaving = false;
  }

  /** Thao tác trong modal không đóng menu avatar phía sau, để ở lại còn trả focus đúng link hoặc nút đăng xuất. */
  function isolateLeaveDialogEvent(event) {
    event.stopPropagation();
  }

  /** Đăng ký chung cho header và link, cùng một dialog gốc; lựa chọn giao diện không tham gia trạng thái bẩn. */
  function initializeLeaveGuard() {
    registerLeaveGuard(askToLeave);
    qs('[data-leave-close]').addEventListener('click', stayOnPage);
    qs('[data-leave-stay]').addEventListener('click', stayOnPage);
    qs('[data-leave-discard]').addEventListener('click', discardAndLeave);
    leaveDialog.addEventListener('cancel', cancelLeaveDialog);
    leaveDialog.addEventListener('close', finishLeaveChoice);
    leaveDialog.addEventListener('click', isolateLeaveDialogEvent);
    leaveDialog.addEventListener('keydown', isolateLeaveDialogEvent);
    document.addEventListener('click', guardNavigationClick, true);
    window.addEventListener('beforeunload', guardBeforeUnload);
    window.addEventListener('pageshow', restoreLeaveGuard);
  }

  /** Kiểm tra quyết định rời trang trước khi tiếp tục một lần lưu đang chờ. */
  function isLeaving() {
    return leaving;
  }

  /** Cho phép điều hướng sau thao tác đã xác nhận như đổi mật khẩu hoặc xoá tài khoản. */
  function allowLeaving() {
    leaving = true;
  }

  return { initialize: initializeLeaveGuard, isLeaving, allowLeaving };
}
