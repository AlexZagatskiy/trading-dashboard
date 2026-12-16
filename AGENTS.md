# Angular component conventions

- Give each component a named directory in its feature or shared area. Keep its TypeScript, HTML template, optional SCSS, and component tests together with a matching basename.
- Load templates with `templateUrl` and component styles with `styleUrl` or `styleUrls`. Keep templates and styles out of the component's TypeScript.
- Prefer Tailwind CSS utilities for layout, spacing, typography, and responsive behavior. Use SCSS for shared design tokens, reusable control styles, and component rules that are clearer in a stylesheet.
