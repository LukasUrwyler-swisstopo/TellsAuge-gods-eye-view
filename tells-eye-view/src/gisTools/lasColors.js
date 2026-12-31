/**
 * @file Farben der Punktklassen (ASPRS LAS 1.4) für Querprofil und Splatting.
 * @module gisTools/lasColors
 */
const CLASS_COLORS = Object.freeze({ 2: '#c08a4a', 3: '#a6d96a', 4: '#5fbf4a', 5: '#1f8f3a', 6: '#e8604c', 9: '#3f9be8', 17: '#b07be0', 7: '#ff3df2', 18: '#ff3df2' });
export const classColor = (code) => CLASS_COLORS[code] || '#b8b8b8';
