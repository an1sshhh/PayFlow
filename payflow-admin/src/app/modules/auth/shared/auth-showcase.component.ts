import { Component } from '@angular/core';

@Component({
  selector: 'app-auth-showcase',
  standalone: true,
  template: `
  <section class="showcase" aria-label="How VePay processes international payments">
    <h2 class="headline">One rail. <span class="accent">Every market.</span></h2>
    <p class="rails-line"><b>135+ currencies</b> · <b>Card schemes</b> · <b>Digital wallets</b> · <b>Bank transfers</b> · <b>Loyalty points</b></p>

    <div class="stage">
      <svg viewBox="0 0 760 470" width="100%" role="img"
        aria-label="A payment travels through checkout, tokenization, 3-D Secure authentication, smart routing and multi-currency settlement"
        style="color: var(--color_primary)">

        <!-- top: payment methods feeding the rail -->
        <g font-family="Arial" font-size="11" font-weight="bold" fill="#0D1B2A" text-anchor="middle">
          <g class="pulse">
            <circle cx="120" cy="62" r="36" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <rect x="104" y="49" width="32" height="21" rx="3.5" fill="currentColor" />
            <rect x="104" y="53.5" width="32" height="4.5" fill="#0D1B2A" />
            <text x="120" y="113">Card schemes</text>
            <text x="120" y="127" font-weight="normal" font-size="9.5" fill="#5A6B80">credit · debit · prepaid</text>
          </g>
          <g class="pulse" style="animation-delay:.5s">
            <circle cx="293" cy="62" r="36" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <rect x="278" y="51" width="30" height="22" rx="4" fill="none" stroke="currentColor" stroke-width="2.2" />
            <rect x="298" y="58" width="10" height="8" rx="2" fill="currentColor" />
            <text x="293" y="113">Digital wallets</text>
            <text x="293" y="127" font-weight="normal" font-size="9.5" fill="#5A6B80">device-based · QR</text>
          </g>
          <g class="pulse" style="animation-delay:1s">
            <circle cx="466" cy="62" r="36" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <g stroke="#0D1B2A" stroke-width="2.2" fill="none">
              <path d="M454 53 l12 -7 12 7 z" fill="#0D1B2A" />
              <path d="M457 56 v11 M466 56 v11 M475 56 v11 M452 69 h28" />
            </g>
            <text x="466" y="113">Bank transfers</text>
            <text x="466" y="127" font-weight="normal" font-size="9.5" fill="#5A6B80">SEPA · ACH · SWIFT · RTP</text>
          </g>
          <g class="pulse" style="animation-delay:1.5s">
            <circle cx="639" cy="62" r="36" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <path d="M639 46l4.6 9.3 10.3 1.5-7.5 7.2 1.8 10.2-9.2-4.8-9.2 4.8 1.8-10.2-7.5-7.2 10.3-1.5z" fill="none" stroke="currentColor" stroke-width="2.2" />
            <text x="639" y="113">Loyalty points</text>
            <text x="639" y="127" font-weight="normal" font-size="9.5" fill="#5A6B80">split-tender with cash</text>
          </g>
        </g>

        <!-- feeders into the hub -->
        <g fill="none" stroke="currentColor" stroke-width="2" opacity=".5">
          <path class="flow" d="M120 134 C 120 168, 220 175, 280 192" />
          <path class="flow" d="M293 134 C 293 160, 330 174, 355 188" />
          <path class="flow" d="M466 134 C 466 160, 430 174, 405 188" />
          <path class="flow" d="M639 134 C 639 168, 540 175, 480 192" />
        </g>

        <!-- middle: VePay orchestration hub -->
        <g>
          <rect x="236" y="184" width="288" height="74" rx="16" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
          <image href="assets/images/vepaylogo.svg" x="258" y="201" width="104" height="40" preserveAspectRatio="xMidYMid meet" />
          <line x1="382" y1="198" x2="382" y2="244" stroke="#DCE7F5" stroke-width="1.5" />
          <text x="398" y="217" font-family="Arial" font-size="9.5" font-weight="bold" letter-spacing="1" fill="currentColor">ORCHESTRATION</text>
          <text x="398" y="231" font-family="Arial" font-size="9.5" font-weight="bold" letter-spacing="1" fill="currentColor">HUB</text>
        </g>

        <!-- bottom: the international process rail -->
        <line x1="100" y1="330" x2="660" y2="330" stroke="#DCE7F5" stroke-width="6" stroke-linecap="round" />
        <line class="flow" x1="100" y1="330" x2="660" y2="330" stroke="currentColor" stroke-width="2" />
        <path class="flow" d="M380 258 L380 322" stroke="currentColor" stroke-width="2" fill="none" opacity=".5" />

        <g class="txn-dot">
          <circle cx="100" cy="330" r="7" fill="#3CB371" />
          <circle cx="100" cy="330" r="11" fill="none" stroke="#3CB371" stroke-width="1.5" opacity=".4" />
        </g>

        <g font-family="Arial" text-anchor="middle">
          <g>
            <circle cx="100" cy="330" r="17" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <text x="100" y="335" font-size="12" font-weight="bold" fill="currentColor">1</text>
            <text x="100" y="372" font-size="12" font-weight="bold" fill="#0D1B2A">Checkout</text>
            <text x="100" y="387" font-size="9.5" fill="#5A6B80">local currency</text>
            <text x="100" y="399" font-size="9.5" fill="#5A6B80">DCC at point of sale</text>
          </g>
          <g>
            <circle cx="240" cy="330" r="17" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <text x="240" y="335" font-size="12" font-weight="bold" fill="currentColor">2</text>
            <text x="240" y="372" font-size="12" font-weight="bold" fill="#0D1B2A">Tokenize</text>
            <text x="240" y="387" font-size="9.5" fill="#5A6B80">network tokens</text>
            <text x="240" y="399" font-size="9.5" fill="#5A6B80">PAN never stored</text>
          </g>
          <g>
            <circle cx="380" cy="330" r="17" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <text x="380" y="335" font-size="12" font-weight="bold" fill="currentColor">3</text>
            <text x="380" y="372" font-size="12" font-weight="bold" fill="#0D1B2A">Authenticate</text>
            <text x="380" y="387" font-size="9.5" fill="#5A6B80">3-D Secure 2 · SCA</text>
            <text x="380" y="399" font-size="9.5" fill="#5A6B80">risk-based exemptions</text>
          </g>
          <g>
            <circle cx="520" cy="330" r="17" fill="#FFFFFF" stroke="currentColor" stroke-width="2" />
            <text x="520" y="335" font-size="12" font-weight="bold" fill="currentColor">4</text>
            <text x="520" y="372" font-size="12" font-weight="bold" fill="#0D1B2A">Route &amp; authorize</text>
            <text x="520" y="387" font-size="9.5" fill="#5A6B80">multi-acquirer · least cost</text>
            <text x="520" y="399" font-size="9.5" fill="#5A6B80">automatic retries</text>
          </g>
          <g>
            <circle cx="660" cy="330" r="17" fill="#FFFFFF" stroke="#3CB371" stroke-width="2.4" />
            <path d="M653.5 330 l4.5 4.5 8 -9" stroke="#3CB371" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round" />
            <text x="660" y="372" font-size="12" font-weight="bold" fill="#0D1B2A">Settle &amp; reconcile</text>
            <text x="660" y="387" font-size="9.5" fill="#5A6B80">FX · multi-currency payout</text>
            <text x="660" y="399" font-size="9.5" fill="#5A6B80">T+1 / T+2 reporting</text>
          </g>
        </g>

        <!-- currency ticker above the rail -->
        <g font-family="Arial" font-size="10.5" font-weight="bold" fill="currentColor" text-anchor="middle" opacity=".85">
          <g><rect x="142" y="282" width="44" height="20" rx="10" fill="#F3F7FC" stroke="#DCE7F5" /><text x="164" y="296">USD</text></g>
          <g><rect x="262" y="282" width="44" height="20" rx="10" fill="#F3F7FC" stroke="#DCE7F5" /><text x="284" y="296">EUR</text></g>
          <g><rect x="442" y="282" width="44" height="20" rx="10" fill="#F3F7FC" stroke="#DCE7F5" /><text x="464" y="296">AED</text></g>
          <g><rect x="562" y="282" width="44" height="20" rx="10" fill="#F3F7FC" stroke="#DCE7F5" /><text x="584" y="296">SGD</text></g>
        </g>

        <!-- settled banner -->
        <g>
          <rect x="250" y="424" width="260" height="36" rx="18" fill="#3CB371" />
          <circle cx="274" cy="442" r="10" fill="#FFFFFF" />
          <path d="M269.5 442 l3.6 3.6 6.4 -7" stroke="#3CB371" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round" />
          <text x="292" y="447" font-family="Arial" font-size="13" font-weight="bold" fill="#FFFFFF">Settled in merchant currency</text>
        </g>
      </svg>
    </div>

    <div class="chips">
      <span class="chip">EMV® 3-D Secure 2</span>
      <span class="chip">Network Tokenization</span>
      <span class="chip">Dynamic Currency Conversion</span>
      <span class="chip">Multi-Acquirer Routing</span>
      <span class="chip">Cross-Border Settlement</span>
      <span class="chip">Chargeback Management</span>
    </div>
  </section>
  `,
  styles: [`
    :host {
      flex: 1;
      display: flex;
      min-width: 0;
    }

    .showcase {
      flex: 1;
      height: 100vh;
      position: relative;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px 36px;
      background:
        radial-gradient(ellipse 65% 45% at 50% 30%, rgba(26, 95, 190, .05), transparent 70%),
        #FFFFFF;
      font-family: Arial, Helvetica, sans-serif;
    }

    .headline {
      font-size: 36px;
      font-weight: bold;
      color: #0D1B2A;
      text-align: center;
      letter-spacing: -.5px;
      margin: 0;
    }

    .headline .accent { color: var(--color_primary); }

    .rails-line {
      margin-top: 10px;
      font-size: 14px;
      color: #5A6B80;
      text-align: center;
    }

    .rails-line b { color: #0D1B2A; }

    .stage {
      width: min(1000px, 100%);
      margin: 16px 0 0;
      display: flex;
      justify-content: center;
    }

    .stage svg {
      display: block;
      width: 100%;
      height: auto;
      max-height: 66vh;
    }

    .flow { stroke-width: 3; stroke-dasharray: 4 8; animation: flow 0.9s linear infinite; }
    @keyframes flow { to { stroke-dashoffset: -12; } }

    .txn-dot { animation: travel 4s linear infinite; }
    @keyframes travel {
      0% { transform: translateX(0); opacity: 0; }
      4% { opacity: 1; }
      96% { opacity: 1; }
      100% { transform: translateX(560px); opacity: 0; }
    }

    .pulse { animation: pulse 1.8s ease-in-out infinite; transform-origin: center; transform-box: fill-box; }
    @keyframes pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.12); } }

    @media (prefers-reduced-motion: reduce) {
      .flow, .txn-dot, .pulse { animation: none; }
    }

    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      justify-content: center;
      max-width: 700px;
      margin-top: 18px;
    }

    .chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 9px 16px;
      border-radius: 999px;
      border: 1px solid #DCE7F5;
      background: #FFFFFF;
      font-size: 13px;
      font-weight: bold;
      color: #0D1B2A;
    }

    .chip svg { flex-shrink: 0; }
    .chip.green { border-color: rgba(60, 179, 113, .45); color: #3CB371; }

    @media (max-width: 768px) {
      :host { display: none; }
    }
  `]
})
export class AuthShowcaseComponent {}
