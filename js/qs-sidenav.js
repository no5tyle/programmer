/* qstored-shared 7ad35e6 · qs-sidenav.js · sha256:5ea972d4c17878f2 · a copy: change it in no5tyle/qstored-shared, then run its scripts/sync.mjs */
/*
 * <qs-sidenav>: the panel down the left of a qStored app, beside <qs-frame>. In the page-based apps it holds the
 * side menu (the nav list below); in the Program Builder, the programs list. Styled by qstored-frame.css; light DOM,
 * so the app's (or its framework's) children stay its own.
 *
 *   <qs-sidenav id="side" label="Your account">
 *     <div class="qs-nav-title">Account</div>            a heading over a group of links
 *     <ul class="qs-nav">
 *       <li><a href="#/account" aria-current="page"><svg>…</svg><span>Account</span><span class="qs-nav-count">3</span></a></li>
 *     </ul>
 *   </qs-sidenav>
 *
 * On a phone (860px or narrower) it's a drawer: <qs-frame nav="side"> (the id) shows a menu button that opens it, and
 * a tap beside it, a link in it, or Escape closes it. drawer="off": no drawer (an app with a phone layout of its own).
 *
 * collapsible: a button at its top (in its [data-side-head] child, if it has one) folds it to a thin strip, and opens
 * it again; collapse-label names what folds away ("the programs list": "Hide the programs list"); remember="key"
 * keeps the choice in this browser ('open' or 'collapsed'). The collapsed attribute is the state.
 *
 * Properties: open (the drawer), collapsed. Events (bubbling): qs-side-collapse ({ detail: { collapsed } }).
 *
 * This is no5tyle/qstored-shared's src/qs-sidenav.js; each app has a copy (scripts/sync.mjs): change it there.
 */
(function () {
  if (customElements.get('qs-sidenav')) return;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const PHONE = '(max-width: 860px)';

  class QsSidenav extends HTMLElement {
    static get observedAttributes() { return ['label', 'collapsed', 'collapse-label', 'collapsible']; }

    connectedCallback() {
      if (!this.hasAttribute('role')) this.setAttribute('role', 'navigation');
      this._label();
      if (!this._wired) {
        this._wired = true;
        // The frame's menu button: open or close the drawer
        this._onNav = (e) => { if (this.id && e.target?.getAttribute?.('nav') === this.id) this.open = e.detail?.open; };
        this._onKey = (e) => { if (e.key === 'Escape' && this.open) this.open = false; };
        document.addEventListener('qs-nav', this._onNav);
        document.addEventListener('keydown', this._onKey);
        this.addEventListener('click', (e) => {
          // A link in it, or the shade beside it (drawn by the panel, so a tap on it lands here)
          if (!this.open) return;
          const r = this.getBoundingClientRect();
          if (e.target.closest('a[href]') || (e.target === this && e.clientX > r.right)) this.open = false;
        });
        if (this.hasAttribute('remember')) {
          let saved = null;
          try { saved = localStorage.getItem(this.getAttribute('remember')); } catch { /* not kept */ }
          if (saved === 'collapsed') this.setAttribute('collapsed', '');
          else if (saved === 'open') this.removeAttribute('collapsed');
        }
      }
      this._toggleButton();
    }

    disconnectedCallback() {
      document.removeEventListener('qs-nav', this._onNav);
      document.removeEventListener('keydown', this._onKey);
      this._wired = false;
    }

    attributeChangedCallback(name) {
      if (name === 'label') this._label();
      else if (this.isConnected) this._toggleButton();
    }

    get open() { return this.hasAttribute('data-open'); }
    set open(v) {
      const open = !!v && (this.getAttribute('drawer') !== 'off') && matchMedia(PHONE).matches;
      this.toggleAttribute('data-open', open);
      if (this.id) document.querySelectorAll(`qs-frame[nav="${CSS.escape(this.id)}"]`).forEach((f) => { f.navOpen = open; });
    }

    get collapsed() { return this.hasAttribute('collapsed'); }
    set collapsed(v) { this.setCollapsed(v, false); }

    /** Folds it to a strip, or opens it; remember: keep the choice (as a click on its button does). */
    setCollapsed(v, remember = true) {
      const was = this.collapsed;
      this.toggleAttribute('collapsed', !!v);
      if (remember && this.hasAttribute('remember')) {
        try { localStorage.setItem(this.getAttribute('remember'), v ? 'collapsed' : 'open'); } catch { /* this visit only */ }
      }
      if (was !== this.collapsed) this.dispatchEvent(new CustomEvent('qs-side-collapse', { bubbles: true, detail: { collapsed: this.collapsed } }));
    }

    _label() {
      const label = this.getAttribute('label');
      if (label && !this.hasAttribute('aria-labelledby')) this.setAttribute('aria-label', label);
    }

    _toggleButton() {
      if (!this.hasAttribute('collapsible')) { this._toggle?.remove(); this._toggle = null; return; }
      if (!this._toggle) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'qs-side-toggle';
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', 'm11 17-5-5 5-5M18 17l-5-5 5-5');
        svg.append(path);
        b.append(svg);
        b.addEventListener('click', () => this.setCollapsed(!this.collapsed));
        this._toggle = b;
      }
      let head = this.querySelector(':scope > [data-side-head]');
      if (!head) {
        head = document.createElement('div');
        head.setAttribute('data-side-head', '');
        this.prepend(head);
      }
      if (this._toggle.parentNode !== head) head.prepend(this._toggle);
      const what = this.getAttribute('collapse-label') || 'the side panel';
      const open = !this.collapsed;
      this._toggle.setAttribute('aria-expanded', String(open));
      if (this.id) this._toggle.setAttribute('aria-controls', this.id);
      this._toggle.title = `${open ? 'Hide' : 'Show'} ${what}`;
      this._toggle.setAttribute('aria-label', this._toggle.title);
    }
  }

  customElements.define('qs-sidenav', QsSidenav);
})();
