import { Component, OnInit } from '@angular/core';


@Component({
  selector: 'app-merchant-onboarding-workflow',
  imports: [],
  templateUrl: './merchant-onboarding-workflow.component.html',
  styleUrl: './merchant-onboarding-workflow.component.scss'
})
export class MerchantOnboardingWorkflowComponent implements OnInit {
  workflowImagePath: string = 'assets/images/mw.png';
  imageLoaded: boolean = false;
  imageError: boolean = false;
  showFullResolution: boolean = false;

  ngOnInit(): void { //NOSONAR
    // Component initialization
 
  }

  onImageLoad(): void {
    this.imageLoaded = true;
    this.imageError = false;

  }

  onImageError(): void {
    this.imageError = true;
    this.imageLoaded = false;
    console.error('Failed to load workflow image');
  }

  openFullResolution(): void {
    this.showFullResolution = true;
    // Prevent body scroll when modal is open
    document.body.style.overflow = 'hidden';
  }

  closeFullResolution(): void {
    this.showFullResolution = false;
    // Restore body scroll
    document.body.style.overflow = 'auto';
  }

  onModalBackdropClick(event: Event): void {
    // Close modal when clicking on backdrop
    if (event.target === event.currentTarget) {
      this.closeFullResolution();
    }
  }
}
