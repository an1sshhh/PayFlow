import { ComponentFixture, TestBed } from '@angular/core/testing';
import { expect, vi } from 'vitest';
import { PfFileUploadComponent, UploadedFile } from './file-upload.component';

describe('PfFileUploadComponent', () => {
  let fixture: ComponentFixture<PfFileUploadComponent>;
  let changes: UploadedFile[][];
  const host = (): HTMLElement => fixture.nativeElement;
  const file = (name: string, size = 10) => {
    const made = new File(['x'], name, { type: 'image/png' });
    Object.defineProperty(made, 'size', { value: size });
    return made;
  };
  const drop = (...files: File[]) => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files } });
    host().querySelector('.zone')!.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };
  const names = () => changes.at(-1)!.map(item => item.name);

  beforeEach(() => {
    fixture = TestBed.createComponent(PfFileUploadComponent);
    changes = [];
    fixture.componentInstance.filesChange.subscribe(files => changes.push(files));
    fixture.detectChanges();
  });

  it('replaces the file when only one is allowed', () => {
    drop(file('a.png'));
    drop(file('b.png'));
    expect(names()).toEqual(['b.png']);
    expect(changes.at(-1)![0]).toMatchObject({ size: 10, type: 'image/png', status: 'pending', progress: 0 });
  });

  it('adds up to maxFiles when several are allowed', () => {
    fixture.componentRef.setInput('multiple', true);
    fixture.componentRef.setInput('maxFiles', 2);
    drop(file('a.png'));
    drop(file('b.png'), file('c.png'));
    expect(names()).toEqual(['a.png', 'b.png']);
  });

  it('says why a file was left out, and still tells the page', () => {
    fixture.componentRef.setInput('allowedTypes', ['PNG']);
    fixture.componentRef.setInput('maxFileSize', 1024);
    drop(file('big.png', 2048));
    expect(host().textContent).toContain('big.png is larger than 1 KB.');
    expect(changes).toEqual([[]]);
    drop(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(host().textContent).toContain('notes.txt is not an accepted file type.');
  });

  it('lets the page remove a file', () => {
    const removed = vi.fn();
    fixture.componentInstance.fileRemove.subscribe(removed);
    drop(file('a.png'));
    fixture.componentInstance.removeFile(fixture.componentInstance.files[0]);
    fixture.detectChanges();
    expect(removed).toHaveBeenCalledTimes(1);
    expect(names()).toEqual([]);
    expect(host().querySelector('li')).toBeNull();
  });

  it('ignores drops while disabled', () => {
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    expect(drop(file('a.png')).defaultPrevented).toBe(false);
    expect(changes).toEqual([]);
  });
});
