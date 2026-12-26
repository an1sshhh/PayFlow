import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AddRuleComponent } from './add-rule.component';

describe('AddRuleComponent', () => {
  let component: AddRuleComponent;
  let fixture: ComponentFixture<AddRuleComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AddRuleComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(AddRuleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('Block Card Number validation (restrictcard)', () => {
    beforeEach(() => {
      component.type = 'restrictcard';
    });

    const expectError = (value: string, error: string) => {
      component.value = value;
      component.validateInput();
      expect(component.inputError).toBe(error);
    };

    it('accepts the 13-digit lower boundary', () => {
      expectError('4111111111111', '');
    });

    it('accepts a 14-digit card number', () => {
      expectError('41111111111111', '');
    });

    it('accepts a 15-digit card number', () => {
      expectError('411111111111111', '');
    });

    it('accepts the 16-digit upper boundary', () => {
      expectError('4111111111111111', '');
    });

    it('rejects 12 digits, one below the lower boundary', () => {
      expectError('411111111111', 'Card number must be at least 13 digits.');
    });

    it('rejects a 10-digit card number that was valid under the old rule', () => {
      expectError('4111111111', 'Card number must be at least 13 digits.');
    });

    it('rejects 17 digits, one above the upper boundary', () => {
      expectError('41111111111111111', 'Card number cannot exceed 16 digits.');
    });

    it('rejects a 19-digit card number that was valid under the old rule', () => {
      expectError('4111111111111111111', 'Card number cannot exceed 16 digits.');
    });

    it('rejects non-numeric values', () => {
      // 16 digits worth of separators — length alone would pass, so this proves
      // the numeric check runs regardless of length.
      expectError('4111-1111-1111-1111', 'Only numeric values are allowed.');
    });

    it('rejects a value with whitespace', () => {
      expectError('4111 1111 1111 1111', 'Only numeric values are allowed.');
    });

    it('rejects a decimal/signed value', () => {
      expectError('+4111111111111', 'Only numeric values are allowed.');
    });

    it('does not flag an empty value', () => {
      expectError('', '');
    });

    it('exposes a max length matching the upper boundary', () => {
      // The template binds [maxLength] to this field, so the input cap and the
      // regex cannot drift apart.
      expect(component.CARD_NUMBER_MAX_LENGTH).toBe(16);
      expect(component.CARD_NUMBER_MIN_LENGTH).toBe(13);
    });

    it('blocks saving while the card number is invalid', () => {
      component.value = '411111111111';
      component.validateInput();
      expect(component.isSubmitDisabled).toBe(true);
    });

    it('allows saving a valid card number', () => {
      component.value = '4111111111111111';
      component.validateInput();
      expect(component.isSubmitDisabled).toBe(false);
    });

    describe('paste handling', () => {
      const paste = (text: string) => {
        const event = {
          clipboardData: { getData: () => text },
          preventDefault: () => { /* no-op */ },
        } as unknown as ClipboardEvent;
        component.onCardPaste(event);
      };

      it('strips separators from a formatted 16-digit card instead of truncating it', () => {
        // Without the handler the native maxlength would cut the raw 19-char string
        // to 16 chars first, leaving a silently wrong 13-digit value.
        paste('4111-1111-1111-1111');
        expect(component.value).toBe('4111111111111111');
        expect(component.inputError).toBe('');
      });

      it('caps an over-long pasted value at the max length', () => {
        paste('4111 1111 1111 1111 999');
        expect(component.value).toBe('4111111111111111');
        expect(component.inputError).toBe('');
      });

      it('leaves an already-clean paste to the browser', () => {
        component.value = '';
        paste('4111111111111111');
        expect(component.value).toBe('');
      });
    });
  });
});
