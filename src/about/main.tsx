import '@fontsource/instrument-serif/latin-400-italic.css';
import '@fontsource/space-grotesk/latin-400.css';
import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-600.css';
import '../app/analytics';
import './about.css';

const light = document.querySelector('.about-light');
if (light) {
  void import('./light-field').then(({ mountLightField }) => mountLightField(light));
}
