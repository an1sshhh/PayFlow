import { ComponentFixture, TestBed } from '@angular/core/testing';

import { BlocklistsComponent } from './blocklists.component';

describe('BlocklistsComponent', () => {
  let component: BlocklistsComponent;
  let fixture: ComponentFixture<BlocklistsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BlocklistsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(BlocklistsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
