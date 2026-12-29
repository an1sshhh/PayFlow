import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export interface PfFlowPart {
  /** Lower case, read after the figure: "891 captured". */
  label: string;
  value: number;
  /** `main` is the ribbon of the logo, with its light tip. */
  tone: 'main' | 'failed' | 'other';
}

/** Units are pixels in height and thousandths of the width, so a ribbon stretches but keeps its thickness. */
const WIDTH = 1000;
const RIBBONS = 88;
const GAP = 16;
/** Two lines of text beside each ribbon need this much. */
const TEXT = 31;
const THINNEST = 2;

/**
 * How a total splits, drawn as ribbons that part from left to right. The figures stand beside them as
 * text, so the drawing itself is hidden from assistive technology.
 *
 *   <pf-flow-chart label="How payments ended" [parts]="[{ label: 'captured', value: 891, tone: 'main' }, ...]" />
 */
@Component({
  selector: 'pf-flow-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flow" [style.height.px]="view().height">
      <svg [attr.viewBox]="'0 0 1000 ' + view().height" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        @for (r of view().ribbons; track $index) {
          @if (r.path) {
            <path [attr.d]="r.path" [attr.data-tone]="r.tone" />
          }
          @if (r.tip) {
            <path [attr.d]="r.tip" data-tone="tip" />
          }
        }
      </svg>
      <ul [attr.aria-label]="label()">
        @for (r of view().ribbons; track $index) {
          <li [style.top.px]="r.textTop"><strong>{{ r.value }}</strong>&ngsp;<span>{{ r.label }}</span></li>
        }
      </ul>
    </div>
  `,
  styleUrl: './flow-chart.component.scss',
})
export class PfFlowChartComponent {
  readonly label = input.required<string>();
  readonly parts = input.required<PfFlowPart[]>();
  readonly format = input<(value: number) => string>(value => value.toLocaleString('en-US'));

  protected readonly view = computed(() => {
    const parts = this.parts();
    const size = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
    const total = parts.reduce((sum, part) => sum + size(part.value), 0);
    const thick = parts.map(part => (size(part.value) ? Math.max(THINNEST, (size(part.value) / total) * RIBBONS) : 0));

    // The right-hand ends lie apart, and far enough for the text beside them.
    const ends: number[] = [];
    let start = 0;
    let end = 0;
    let text = 0;
    const ribbons = parts.map((part, i) => {
      const h = thick[i];
      const to = Math.max(end, text + TEXT / 2 - h / 2);
      const from = start;
      ends.push(to + h);
      start += h;
      end = to + h + GAP;
      const textTop = to + h / 2 - TEXT / 2;
      text = textTop + TEXT;
      return { ...part, h, from, to, textTop };
    });
    const height = Math.ceil(Math.max(TEXT, text, ...ends));
    // The left-hand side starts a little lower, so that the main ribbon rises.
    const drop = Math.min(12, Math.max(0, height - start));

    return {
      height,
      ribbons: ribbons.map(({ label, value, tone, h, from, to, textTop }) => {
        const y0 = round(from + drop);
        const y1 = round(to);
        return {
          label,
          tone,
          value: this.format()(value),
          textTop: round(textTop),
          path: h
            ? `M0 ${y0}C650 ${y0} 650 ${y1} ${WIDTH} ${y1}V${round(to + h)}C650 ${round(to + h)} 650 ${round(from + drop + h)} 0 ${round(from + drop + h)}z`
            : '',
          tip: h && tone === 'main' ? `M943 ${y1}H${WIDTH}V${round(to + h)}H886z` : '',
        };
      }),
    };
  });
}

const round = (value: number): number => Math.round(value * 10) / 10;
