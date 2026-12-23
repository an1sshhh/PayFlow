import { Injectable } from '@angular/core';

import {
  WorkflowDiagram,
  WorkflowEdgeLabel,
  WorkflowNode,
  WorkflowPalette,
} from './merchant-onboarding-workflow.models';

export const WORKFLOW_FILE_NAME = 'merchant-onboarding-workflow.svg';

const LABEL_HEIGHT = 22;
const LABEL_CHAR_WIDTH = 6.4;
const LABEL_PADDING = 14;
const NODE_FONT_SIZE = 15;
const LABEL_FONT_SIZE = 11;
const GRID_STEP = 40;

/**
 * Start -> Approver, then either Approval2 or Approver 3, then Finish (both approval branches
 * end in Finish).
 */
export const ONBOARDING_WORKFLOW: WorkflowDiagram = {
  width: 1040,
  height: 340,
  nodes: [
    { id: 'start', label: 'Start', x: 20, y: 136, width: 90, height: 44 },
    { id: 'approver', label: 'Approver', x: 210, y: 136, width: 120, height: 44 },
    { id: 'approval2', label: 'Approval2', x: 540, y: 36, width: 130, height: 44 },
    { id: 'approver3', label: 'Approver 3', x: 540, y: 256, width: 130, height: 44 },
    { id: 'finish', label: 'Finish', x: 920, y: 136, width: 100, height: 44 },
  ],
  edges: [
    {
      id: 'start-approver',
      from: 'start',
      to: 'approver',
      path: 'M110 158 H210',
      label: 'Start to Approver',
      labelX: 160,
      labelY: 128,
    },
    {
      id: 'approver-approval2',
      from: 'approver',
      to: 'approval2',
      path: 'M330 158 H400 V58 H540',
      label: 'Approver to Approval2',
      labelX: 470,
      labelY: 58,
    },
    {
      id: 'approver-approver3',
      from: 'approver',
      to: 'approver3',
      path: 'M270 180 V278 H540',
      label: 'Approver to Approver 3',
      labelX: 405,
      labelY: 278,
    },
    {
      id: 'approval2-finish',
      from: 'approval2',
      to: 'finish',
      path: 'M670 58 H780 V158 H920',
    },
    {
      id: 'approver3-finish',
      from: 'approver3',
      to: 'finish',
      path: 'M670 278 H780 V158 H920',
      label: 'Approver 3 to Finish',
      labelX: 850,
      labelY: 158,
    },
  ],
};

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

@Injectable({ providedIn: 'root' })
export class MerchantOnboardingWorkflowService {
  diagram(): WorkflowDiagram {
    return ONBOARDING_WORKFLOW;
  }

  /** Label boxes centred on each labelled edge. */
  labels(diagram: WorkflowDiagram): WorkflowEdgeLabel[] {
    return diagram.edges.flatMap((edge) => {
      if (!edge.label || edge.labelX === undefined || edge.labelY === undefined) {
        return [];
      }
      const width = Math.round(edge.label.length * LABEL_CHAR_WIDTH + LABEL_PADDING);
      return [
        {
          id: edge.id,
          text: edge.label,
          x: edge.labelX - width / 2,
          y: edge.labelY - LABEL_HEIGHT / 2,
          width,
          height: LABEL_HEIGHT,
          textX: edge.labelX,
          textY: edge.labelY,
        },
      ];
    });
  }

  /** Background grid lines (vertical, then horizontal). */
  gridLines(diagram: WorkflowDiagram): { vertical: number[]; horizontal: number[] } {
    const steps = (size: number): number[] =>
      Array.from({ length: Math.floor(size / GRID_STEP) }, (_, index) => (index + 1) * GRID_STEP);
    return { vertical: steps(diagram.width), horizontal: steps(diagram.height) };
  }

  nodeCentre(node: WorkflowNode): { x: number; y: number } {
    return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
  }

  /** Standalone SVG file of the diagram with the theme colours written in. */
  toSvgFile(diagram: WorkflowDiagram, palette: WorkflowPalette): string {
    const { vertical, horizontal } = this.gridLines(diagram);
    const font = escapeXml(palette.fontFamily);
    const parts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${diagram.width}" height="${diagram.height}" viewBox="0 0 ${diagram.width} ${diagram.height}" font-family="${font}">`,
      `<title>Merchant onboarding workflow</title>`,
      `<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="${palette.edge}"/></marker></defs>`,
      `<rect width="100%" height="100%" fill="${palette.background}"/>`,
      ...vertical.map((x) => `<line x1="${x}" y1="0" x2="${x}" y2="${diagram.height}" stroke="${palette.grid}" stroke-width="1"/>`),
      ...horizontal.map((y) => `<line x1="0" y1="${y}" x2="${diagram.width}" y2="${y}" stroke="${palette.grid}" stroke-width="1"/>`),
      ...diagram.edges.map(
        (edge) =>
          `<path d="${edge.path}" fill="none" stroke="${palette.edge}" stroke-width="2" marker-end="url(#arrow)"/>`,
      ),
      ...this.labels(diagram).map(
        (label) =>
          `<rect x="${label.x}" y="${label.y}" width="${label.width}" height="${label.height}" fill="${palette.labelFill}" stroke="${palette.edge}" stroke-width="1.5"/>` +
          `<text x="${label.textX}" y="${label.textY}" font-size="${LABEL_FONT_SIZE}" fill="${palette.labelText}" text-anchor="middle" dominant-baseline="central">${escapeXml(label.text)}</text>`,
      ),
      ...diagram.nodes.map((node) => {
        const centre = this.nodeCentre(node);
        return (
          `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="2" fill="${palette.nodeFill}" stroke="${palette.nodeStroke}" stroke-width="1.5"/>` +
          `<text x="${centre.x}" y="${centre.y}" font-size="${NODE_FONT_SIZE}" font-weight="600" fill="${palette.nodeText}" text-anchor="middle" dominant-baseline="central">${escapeXml(node.label)}</text>`
        );
      }),
      `</svg>`,
    ];
    return parts.join('\n');
  }
}
