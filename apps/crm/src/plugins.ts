import relationships from './relationships.js';
import sales from './sales.js';
import success from './success.js';
import pipeline from './pipeline.js';
import workspace from './workspace.js';
export const plugins = [relationships, sales, success, workspace, pipeline] as const;
