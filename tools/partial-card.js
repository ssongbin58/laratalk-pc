/* =====================================================================
   🪪 내 명함 — 안내표 이미지 아래·답문의 서명에 들어가는 내 연락처
   · 전화번호·이메일은 코드에 넣지 않는다(공개 저장소). 이 PC 의 브라우저에만 저장한다.
   · 저장 위치: localStorage 'laratalk.card.v1'  (라라톡 PC 파일을 새로 덮어써도 그대로)
   · 비어 있으면 그 줄은 아예 넣지 않는다(빈 전화번호 줄이 나가지 않게).
   ===================================================================== */

(function () {
  const KEY = 'laratalk.card.v1';
  const DEFAULTS = { phone: '', email: '' };

  function read() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
      return {
        phone: typeof raw.phone === 'string' ? raw.phone : DEFAULTS.phone,
        email: typeof raw.email === 'string' ? raw.email : DEFAULTS.email,
      };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function write(next) {
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
      return true;
    } catch {
      return false;
    }
  }

  function clean(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max);
  }

  const card = {
    get() {
      return read();
    },
    phone() {
      return read().phone;
    },
    email() {
      return read().email;
    },
    /** 안내표 이미지 아래 한 줄 — 비어 있는 값은 건너뛴다. */
    footer(prefix) {
      const c = read();
      return [prefix, c.phone, c.email].filter(Boolean).join('  |  ');
    },
  };

  function fillPanel() {
    const c = read();
    const p = document.getElementById('cardPhone');
    const e = document.getElementById('cardEmail');
    if (p && document.activeElement !== p) p.value = c.phone;
    if (e && document.activeElement !== e) e.value = c.email;
    const note = document.getElementById('cardNote');
    if (note) {
      note.textContent = c.phone || c.email
        ? '이 PC 에만 저장돼 있어요. 안내표 이미지와 답문의 서명에 들어갑니다.'
        : '한 번만 적어 두면 안내표 이미지 아래와 답문의 서명에 들어갑니다. (이 PC 에만 저장)';
    }
  }

  function togglePanel(force) {
    const modal = document.getElementById('cardPanel');
    if (!modal) return;
    const open = typeof force === 'boolean' ? force : !modal.classList.contains('open');
    if (open) {
      fillPanel();
      modal.classList.add('open');
      const first = document.getElementById('cardPhone');
      if (first) setTimeout(() => first.focus(), 30);
    } else {
      modal.classList.remove('open');
    }
  }

  function saveFromPanel() {
    const phone = clean(document.getElementById('cardPhone') && document.getElementById('cardPhone').value, 40);
    const email = clean(document.getElementById('cardEmail') && document.getElementById('cardEmail').value, 80);
    const ok = write({ phone, email });
    if (typeof showToast === 'function') showToast(ok ? '명함을 저장했어요' : '이 브라우저에는 저장할 수 없어요');
    fillPanel();
    // 안내 미리보기·답문의 서명이 바로 반영되도록 한 번 다시 그린다.
    try {
      if (typeof renderReply === 'function') renderReply();
    } catch {}
  }

  window.LaraCard = card;
  // 화면의 onclick="toggleCardPanel(true)" · onclick="saveCardPanel()" 이 부르는 이름
  window.toggleCardPanel = togglePanel;
  window.saveCardPanel = saveFromPanel;

  document.addEventListener('DOMContentLoaded', () => {
    const modal = document.getElementById('cardPanel');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) togglePanel(false);
      });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const modal = document.getElementById('cardPanel');
      if (modal && modal.classList.contains('open')) togglePanel(false);
    }
  });
})();
