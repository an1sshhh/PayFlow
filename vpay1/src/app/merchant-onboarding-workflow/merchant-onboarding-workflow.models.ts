/**
 * Masters > Merchant Onboarding Workflow: the approval path a new merchant goes through, drawn
 * as a diagram (steps and the transitions between them).
 */

/** One step of the workflow, placed on the diagram canvas. */
export interface WorkflowNode {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A transition between two steps, drawn as an orthogonal path with an optional label. */
export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  /** SVG path data of the connector. */
  path: string;
  label?: string;
  /** Centre of the label box. */
  labelX?: number;
  labelY?: number;
}

/** A label box laid out for rendering. */
export interface WorkflowEdgeLabel {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  textX: number;
  textY: number;
}

export interface WorkflowDiagram {
  width: number;
  height: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

/** Colours resolved from the theme when the diagram is exported as a file. */
export interface WorkflowPalette {
  background: string;
  grid: string;
  nodeFill: string;
  nodeStroke: string;
  nodeText: string;
  edge: string;
  labelFill: string;
  labelText: string;
  fontFamily: string;
}
