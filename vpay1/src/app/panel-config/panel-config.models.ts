/** Configurations > Panel Configuration: the panel's name, description, logo and favicon. */

/** The stored site configuration (logo and favicon are served as images, never in this record). */
export interface PanelSiteConfig {
  name: string;
  desc: string;
}

/** What the form edits. */
export interface PanelConfigValue {
  applicationName: string;
  description: string;
}

/** An image picked for upload, with its local preview URL (an object URL, revoked when replaced). */
export interface PanelImageSelection {
  file: File;
  previewUrl: string;
}

export type PanelImageKind = 'logo' | 'favicon';
