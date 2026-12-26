import { Component, ElementRef, forwardRef, HostListener } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';


@Component({
  selector: 'vms-search',
  standalone: true,
  imports: [],
  templateUrl: './vms-search.component.html',
  styleUrl: './vms-search.component.css',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsSearchComponent),
      multi: true
    }
  ]
})
export class VmsSearchComponent implements ControlValueAccessor {
  value: { text: string; field: any } = { text: '', field: null }; // NOSONAR
  isExpanded = false;
  disabled = false;

  onChange = (_: any) => { }; // NOSONAR
  onTouched = () => { }; // NOSONAR

  constructor(private readonly eRef: ElementRef) { }

  writeValue(obj: any): void { // NOSONAR
    if (obj) {
      this.value = obj;
    } else {
      this.value = { text: '', field: null };
    }
  }

  registerOnChange(fn: any): void { // NOSONAR
    this.onChange = fn;
  }

  registerOnTouched(fn: any): void { // NOSONAR
    this.onTouched = fn;
  }

  setDisabledState?(isDisabled: boolean): void {
    this.disabled = isDisabled;
  }

  expandSearch() {
    this.isExpanded = true;
  }

  collapseSearch() {
    this.isExpanded = false;
    this.onTouched();
  }

  onInput(event: Event) {
    const target = event.target as HTMLInputElement;
    this.value.text = target.value;
    this.onChange(this.value);
  }

  onFieldSelect(field: any) { // NOSONAR
    this.value.field = field;
    this.onChange(this.value);
  }

  @HostListener('document:click', ['$event'])
  clickout(event: MouseEvent) {
    if (!this.eRef.nativeElement.contains(event.target)) {
      this.collapseSearch();
    }
  }
}
