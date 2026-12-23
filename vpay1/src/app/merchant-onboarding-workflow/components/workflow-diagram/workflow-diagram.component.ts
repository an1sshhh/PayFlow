import { Component, inject, input } from '@angular/core';

import { MerchantOnboardingWorkflowService } from '../../merchant-onboarding-workflow.service';

/** The onboarding workflow drawn as SVG (themed through CSS variables). */
@Component({
  selector: 'app-workflow-diagram',
  standalone: true,
  templateUrl: './workflow-diagram.component.html',
  styleUrls: ['./workflow-diagram.component.scss'],
})
export class WorkflowDiagramComponent {
  private readonly service = inject(MerchantOnboardingWorkflowService);

  /** Keeps the arrow marker id unique when the diagram is on the page twice. */
  readonly scope = input<string>('page');
  /** Full size (scrolls sideways) instead of shrinking to the container. */
  readonly minWidth = input<boolean>(false);

  protected readonly diagram = this.service.diagram();
  protected readonly labels = this.service.labels(this.diagram);
  protected readonly grid = this.service.gridLines(this.diagram);
  protected readonly viewBox = `0 0 ${this.diagram.width} ${this.diagram.height}`;

  protected centreX(x: number, width: number): number {
    return x + width / 2;
  }

  protected centreY(y: number, height: number): number {
    return y + height / 2;
  }
}
