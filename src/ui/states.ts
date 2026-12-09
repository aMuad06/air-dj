// Every non-happy-path state the app can be in, in one place: the start
// screen, loading progress, notices (errors with a next step), the status
// hint, and toasts.
import { $, setText } from './dom';

export interface NoticeAction {
  label: string;
  run(): void;
}

export interface Notice {
  title: string;
  body: string;
  primary: NoticeAction;
  secondary?: NoticeAction;
}

export type HintTone = 'info' | 'warn';

export class States {
  readonly app = $('app');
  private notice = $('notice');
  private hint = $('hint');
  private hintText = $('hint-text');
  private hintAction = $<HTMLButtonElement>('hint-action');
  private progress = $('progress');
  private progressBar = $('progress-bar');
  private toast = $('toast');
  private toastText = $('toast-text');
  private toastAction = $<HTMLButtonElement>('toast-action');
  private toastTimer = 0;
  private lastFocus: HTMLElement | null = null;
  private hintKey = '';

  // ---------- Start screen ----------

  setStartBusy(busy: boolean, label = 'Starting…') {
    $('start').setAttribute('aria-busy', String(busy));
    setText($('btn-start'), busy ? label : 'Start');
  }

  /** The camera can't be used at all: offer keyboard and mouse instead. */
  showUnsupportedStart(body: string) {
    setText($('start-lede'), body);
    $('btn-start').hidden = true;
    $('btn-keys').className = 'btn btn--primary btn--lg';
  }

  showPlay() {
    this.app.dataset.screen = 'play';
    $('start').setAttribute('aria-hidden', 'true');
    $('start').inert = true;
    for (const id of ['bar', 'waves', 'deck-a', 'deck-b', 'mixer']) $(id).hidden = false;
  }

  setCamera(on: boolean) {
    this.app.dataset.camera = on ? 'on' : 'off';
  }

  // ---------- Notices ----------

  get noticeOpen() {
    return !this.notice.hidden;
  }

  showNotice(n: Notice) {
    this.lastFocus = document.activeElement as HTMLElement | null;
    setText($('notice-title'), n.title);
    setText($('notice-body'), n.body);
    const primary = $<HTMLButtonElement>('notice-primary');
    const secondary = $<HTMLButtonElement>('notice-secondary');
    primary.textContent = n.primary.label;
    primary.onclick = () => {
      this.hideNotice();
      n.primary.run();
    };
    secondary.hidden = !n.secondary;
    if (n.secondary) {
      secondary.textContent = n.secondary.label;
      secondary.onclick = () => {
        this.hideNotice();
        n.secondary!.run();
      };
    }
    primary.dataset.dwell = '';
    secondary.dataset.dwell = '';
    this.notice.hidden = false;
    primary.focus();
  }

  hideNotice() {
    if (this.notice.hidden) return;
    this.notice.hidden = true;
    this.lastFocus?.focus?.();
  }

  // ---------- Progress ----------

  setProgress(p: number | null) {
    if (p === null) {
      this.progress.hidden = true;
      return;
    }
    this.progress.hidden = false;
    this.progress.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    this.progressBar.style.transform = `scaleX(${p.toFixed(3)})`;
  }

  // ---------- Hint ----------

  /** One persistent status line under the bar. `key` dedupes repeated calls. */
  setHint(text: string | null, opts: { tone?: HintTone; action?: NoticeAction } = {}) {
    if (!text) {
      if (!this.hint.hidden) this.hint.hidden = true;
      this.hintKey = '';
      return;
    }
    const key = `${text}|${opts.action?.label ?? ''}|${opts.tone ?? 'info'}`;
    if (key === this.hintKey && !this.hint.hidden) return;
    this.hintKey = key;
    setText(this.hintText, text);
    this.hint.dataset.tone = opts.tone ?? 'info';
    this.hint.hidden = false;
    this.hintAction.hidden = !opts.action;
    if (opts.action) {
      this.hintAction.textContent = opts.action.label;
      this.hintAction.onclick = opts.action.run;
      this.hintAction.dataset.dwell = '';
    }
  }

  // ---------- Toast ----------

  get toastOpen() {
    return !this.toast.hidden;
  }

  /** A brief message under the bar. With an action it stays up longer and can be dwell-clicked. */
  showToast(text: string, action?: NoticeAction, ms = action ? 6000 : 1600) {
    if (!text) return;
    clearTimeout(this.toastTimer);
    setText(this.toastText, text);
    this.toastAction.hidden = !action;
    if (action) {
      this.toastAction.textContent = action.label;
      this.toastAction.dataset.dwell = '';
      this.toastAction.onclick = () => {
        this.hideToast();
        action.run();
      };
    }
    // Restart the entrance animation.
    this.toast.hidden = true;
    void this.toast.offsetWidth;
    this.toast.hidden = false;
    this.toastTimer = window.setTimeout(() => this.hideToast(), ms);
  }

  hideToast() {
    clearTimeout(this.toastTimer);
    this.toast.hidden = true;
  }
}
