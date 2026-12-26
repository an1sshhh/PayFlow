import { ComponentFixture, TestBed } from '@angular/core/testing';
import { InstantComponent } from './instant.component';

describe('InstantComponent', () => {
  let component: InstantComponent;
  let fixture: ComponentFixture<InstantComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [InstantComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(InstantComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should initialize with default values', () => {
    expect(component.isModalOpen).toBe(true);
    expect(component.selectedMerchants).toEqual([]);
    expect(component.emailIdsInput).toBe('');
    expect(component.isSending).toBe(false);
  });

  it('should validate form correctly', () => {
    // Initially invalid
    expect(component.isFormValid).toBe(false);
    
    // Set required fields
    component.fromDate = new Date('2023-01-01T10:00');
    component.tillDate = new Date('2023-01-01T18:00');
    component.selectedMerchants = ['merchant1'];
    component.emailIdsInput = 'test@example.com';
    component.docFormat.csv = true;
    
    expect(component.isFormValid).toBe(true);
  });
});
