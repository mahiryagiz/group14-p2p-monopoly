import { defineConfig } from 'vite';

// A relative base lets the same build work on Netlify and under a GitHub Pages sub-path.
export default defineConfig({ base: './' });
