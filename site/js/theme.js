/* Monocross Studios: theme layer.
   Ambient backdrop only. No pointer-tracking highlights on every surface
   (those were expensive and made glass feel generic). */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var backdrop = document.createElement('div');
  backdrop.className = 'bg-fx';
  backdrop.setAttribute('aria-hidden', 'true');
  for (var i = 0; i < 3; i++) backdrop.appendChild(document.createElement('i'));
  document.body.insertBefore(backdrop, document.body.firstChild);

  // Ambient is CSS-driven. Reduced motion freezes the blobs via theme.css.
  if (reduceMotion) return;
})();
