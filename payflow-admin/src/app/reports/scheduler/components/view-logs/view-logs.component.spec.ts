import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ViewLogsComponent } from './view-logs.component';

describe('ViewLogsComponent', () => {
  let component: ViewLogsComponent;
  let fixture: ComponentFixture<ViewLogsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewLogsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ViewLogsComponent);
    component = fixture.componentInstance;
    
    // Set required inputs
    component.schedulerId = 'test-scheduler-id';
    component.merchantName = 'Test Merchant';
    
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should initialize with default values', () => {
    expect(component.isModalOpen).toBe(true);
    expect(component.currentTab).toBe('daily');
    expect(component.itemsPerPage).toBe(5);
  });

  it('should switch tabs correctly', () => {
    component.setTab('weekly');
    expect(component.currentTab).toBe('weekly');
    
    component.setTab('monthly');
    expect(component.currentTab).toBe('monthly');
    
    component.setTab('instant');
    expect(component.currentTab).toBe('instant');
  });

  it('should truncate text correctly', () => {
    const longText = 'This is a very long text that should be truncated';
    const truncated = component.truncateText(longText, 20);
    expect(truncated).toBe('This is a very long ...');
    
    const shortText = 'Short text';
    const notTruncated = component.truncateText(shortText, 20);
    expect(notTruncated).toBe('Short text');
  });

  it('should handle pagination correctly', () => {
    // Set up some test data
    component.dailyReports = Array(15).fill(null).map((_, i) => ({
      merchantName: `Merchant ${i}`,
      emailIds: [`email${i}@test.com`],
      status: 'success',
      attachments: [`file${i}.pdf`],
      sentAt: new Date().toISOString(),
      errorMessage: ''
    }));

    expect(component.paginatedDailyReports.length).toBe(5);
    
    component.onDailyPageChange({ page: 2, pageSize: 10 });
    expect(component.dailyCurrentPage).toBe(2);
  });
});
