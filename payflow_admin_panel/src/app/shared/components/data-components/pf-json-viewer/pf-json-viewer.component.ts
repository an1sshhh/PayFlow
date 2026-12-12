import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { PfCopyButtonComponent } from '../../ui-components/pf-copy-button/pf-copy-button.component';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';

type JsonTokenKind = 'key' | 'string' | 'number' | 'boolean' | 'null' | 'plain';

interface JsonToken {
  kind: JsonTokenKind;
  text: string;
}

const TOKEN_PATTERN =
  /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/**
 * Read-only, syntax-highlighted JSON (webhook payloads, raw gateway responses, metadata,
 * activity changes). Text is rendered as text nodes, never as HTML.
 *
 *   <pf-json-viewer [data]="delivery.payload" title="Payload"></pf-json-viewer>
 */
@Component({
  selector: 'pf-json-viewer',
  standalone: true,
  imports: [PfCopyButtonComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-json-viewer.component.html',
  styleUrls: ['./pf-json-viewer.component.scss'],
})
export class PfJsonViewerComponent {
  readonly data = input<unknown>(null);
  readonly title = input<string>('');
  /** Height before the viewer scrolls; the expand button removes the limit. */
  readonly maxHeight = input<number>(360);
  readonly copyable = input<boolean>(true);
  /** Very large documents are cut after this many characters. */
  readonly maxChars = input<number>(100000);

  protected readonly expanded = signal(false);

  protected readonly text = computed(() => {
    const data = this.data();
    if (data === undefined) {
      return '';
    }
    if (typeof data === 'string') {
      try {
        return JSON.stringify(JSON.parse(data), null, 2);
      } catch {
        return data;
      }
    }
    try {
      return JSON.stringify(data, null, 2) ?? '';
    } catch {
      return String(data);
    }
  });

  protected readonly truncated = computed(() => this.text().length > this.maxChars());

  protected readonly tokens = computed<JsonToken[]>(() => {
    const source = this.truncated() ? this.text().slice(0, this.maxChars()) : this.text();
    const tokens: JsonToken[] = [];
    let last = 0;
    for (const match of source.matchAll(TOKEN_PATTERN)) {
      const index = match.index ?? 0;
      if (index > last) {
        tokens.push({ kind: 'plain', text: source.slice(last, index) });
      }
      const value = match[0];
      tokens.push({ kind: PfJsonViewerComponent.kindOf(value), text: value });
      last = index + value.length;
    }
    if (last < source.length) {
      tokens.push({ kind: 'plain', text: source.slice(last) });
    }
    return tokens;
  });

  protected toggle(): void {
    this.expanded.update((expanded) => !expanded);
  }

  private static kindOf(value: string): JsonTokenKind {
    if (value.startsWith('"')) {
      return /:\s*$/.test(value) ? 'key' : 'string';
    }
    if (value === 'true' || value === 'false') {
      return 'boolean';
    }
    if (value === 'null') {
      return 'null';
    }
    return 'number';
  }
}
