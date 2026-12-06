import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Shader from '../spectral/Shader';
import aboutShader from '../spectral/shaders/about.glsl?raw';
import aboutMobileShader from '../spectral/shaders/about-mobile.glsl?raw';

function AboutLightField() {
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 640px)').matches);
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    const mobileQuery = window.matchMedia('(max-width: 640px)');
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMobileChange = () => setMobile(mobileQuery.matches);
    const onMotionChange = () => setReducedMotion(motionQuery.matches);
    mobileQuery.addEventListener('change', onMobileChange);
    motionQuery.addEventListener('change', onMotionChange);
    return () => {
      mobileQuery.removeEventListener('change', onMobileChange);
      motionQuery.removeEventListener('change', onMotionChange);
    };
  }, []);

  return (
    <Shader
      fragment={mobile ? aboutMobileShader : aboutShader}
      animate={!reducedMotion}
      maxDpr={1}
    />
  );
}

export function mountLightField(element: Element) {
  createRoot(element).render(<AboutLightField />);
}
