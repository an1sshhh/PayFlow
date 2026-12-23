import { Component, ElementRef, inject, signal } from '@angular/core';

import {
  PfButtonComponent,
  PfCardComponent,
  PfIconComponent,
  PfModalComponent,
  PfPageHeaderComponent,
} from '../shared/components';
import { ToasterService } from '../shared/services/toaster.service';
import { downloadFile } from '../shared/utils';
import { WorkflowDiagramComponent } from './components/workflow-diagram/workflow-diagram.component';
import { WorkflowPalette } from './merchant-onboarding-workflow.models';
import {
  MerchantOnboardingWorkflowService,
  WORKFLOW_FILE_NAME,
} from './merchant-onboarding-workflow.service';

/**
 * Masters > Merchant Onboarding Workflow: the onboarding approval diagram. Click it (or "View
 * full resolution") to open it large; download it as an SVG file.
 */
@Component({
  selector: 'app-merchant-onboarding-workflow',
  standalone: true,
  imports: [
    WorkflowDiagramComponent,
    PfButtonComponent,
    PfCardComponent,
    PfIconComponent,
    PfModalComponent,
    PfPageHeaderComponent,
  ],
  templateUrl: './merchant-onboarding-workflow.component.html',
  styleUrls: ['./merchant-onboarding-workflow.component.scss'],
})
export class MerchantOnboardingWorkflowComponent {
  private readonly service = inject(MerchantOnboardingWorkflowService);
  private readonly toaster = inject(ToasterService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly fullResolutionOpen = signal(false);

  protected openFullResolution(): void {
    this.fullResolutionOpen.set(true);
  }

  protected closeFullResolution(): void {
    this.fullResolutionOpen.set(false);
  }

  protected download(): void {
    downloadFile(WORKFLOW_FILE_NAME, this.service.toSvgFile(this.service.diagram(), this.palette()), 'image/svg+xml');
    this.toaster.success('Workflow diagram downloaded');
  }

  /** Theme colours of the page, written into the exported file. */
  private palette(): WorkflowPalette {
    const style = getComputedStyle(this.host.nativeElement);
    const read = (name: string): string => style.getPropertyValue(name).trim();
    return {
      background: read('--neutral_25'),
      grid: read('--divider_color'),
      nodeFill: read('--card_background'),
      nodeStroke: read('--neutral_400'),
      nodeText: read('--font_color_title'),
      edge: read('--color_primary_navy'),
      labelFill: read('--card_background'),
      labelText: read('--font_color_secondary'),
      fontFamily: read('--font_family') || 'Arial, sans-serif',
    };
  }
}
