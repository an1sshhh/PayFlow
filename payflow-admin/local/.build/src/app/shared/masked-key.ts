import { Component, input } from '@angular/core';


@Component({
    selector: 'app-masked-key',
    standalone: true,
    imports: [],
    template: `
        {{showMasked()}}
        @if (!show) {
          <button
            class="btn btn-link p-0 border-0 bg-transparent"
            style="cursor:pointer;"
            (click)="show=true"
            (keydown.enter)="show=true"
            (keydown.space)="show=true"
            aria-label="Show full key">
            <i class="fas fa-eye"></i>
          </button>
        }
        @if (show) {
          <button
            class="btn btn-link p-0 border-0 bg-transparent"
            style="cursor:pointer;"
            (click)="show=false"
            (keydown.enter)="show=false"
            (keydown.space)="show=false"
            aria-label="Hide key">
            <i class="fas fa-eye-slash"></i>
          </button>
        }
        `
})
export class MaskedKeyComponent {
    readonly key = input('');
    show = false;
    showMasked() {
        if (this.show === true) {
            return this.key();
        } else {
            const key = this.key();
            if (key) { // NOSONAR
                return key.substring(0, 3) + "*********" + key.substring(key.length - 3, key.length)
            } else {
                return "****************"
            }
        }
    }
}