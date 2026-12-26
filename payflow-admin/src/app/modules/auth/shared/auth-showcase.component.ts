import { Component } from '@angular/core';

/** PayFlow brand panel beside the sign-in forms (replaces the PayFlow artwork, same selector and class). */
@Component({
  selector: 'app-auth-showcase',
  standalone: true,
  template: `
  <section class="brand" aria-label="About PayFlow">
    <div class="pitch">
      <h2>Payment orchestration<br />and <span>smart routing.</span></h2>
      <p>Integrate once. PayFlow decides which acquirer processes each transaction.</p>
    </div>
    <ul>
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2" /><circle cx="19" cy="5" r="2.2" /><circle cx="19" cy="19" r="2.2" /><path d="M7.2 12H11c3 0 2-7 5.8-7M11 12c3 0 2 7 5.8 7" /></svg>
        <div><strong>Smart routing</strong>Route payments by success rate and cost.</div>
      </li>
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4L3.5 9.3M3.5 4.5v4.8h4.8M4 13a8 8 0 0 0 14.3 4l2.2-2.3M20.5 19.5v-4.8h-4.8" /></svg>
        <div><strong>Automatic fallback</strong>Retry with another acquirer if the first times out.</div>
      </li>
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h9l4 4v14H6zM15 3v4h4M9.5 12h6M9.5 16h6" /></svg>
        <div><strong>Settlements report</strong>See what each acquirer has settled and still holds.</div>
      </li>
    </ul>
  </section>
  `,
  styles: [`
    :host { flex: 1; display: flex; min-width: 0; }

    .brand {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 48px;
      height: 100vh;
      padding: 6vh 5vw max(16vh, 9rem);
      overflow: hidden;
      background:
        url('/brand/flow.svg') center bottom / 100% min(32%, 32vh) no-repeat,
        radial-gradient(ellipse at 90% 115%, #1858b4, transparent 56%),
        linear-gradient(155deg, #10294d, #0d1b2a 75%);
      color: #a9b8c9;
      font-family: Arial, Helvetica, sans-serif;
    }

    .pitch { margin-top: auto; }

    h2 {
      margin: 0;
      color: #ffffff;
      font-size: clamp(2rem, 3.45vw, 4rem);
      font-weight: 700;
      line-height: 1.08;
      letter-spacing: -0.045em;
    }

    h2 span { color: #65edcb; }

    p { max-width: 40ch; margin: 20px 0 0; font-size: 16px; line-height: 1.5; }

    ul { display: flex; flex-direction: column; gap: 24px; margin: 0 0 auto; padding: 0; list-style: none; }

    li { display: flex; align-items: center; gap: 12px; font-size: 13px; line-height: 1.5; }

    li strong { display: block; color: #ffffff; font-size: 14px; font-weight: 600; }

    li svg {
      flex: 0 0 40px;
      width: 40px;
      height: 40px;
      padding: 11px;
      border-radius: 8px;
      background: #204474;
      fill: none;
      stroke: #65edcb;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    @media (max-width: 768px) { :host { display: none; } }
  `]
})
export class AuthShowcaseComponent {}
