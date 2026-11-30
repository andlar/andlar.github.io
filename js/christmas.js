(function () {
  // Show the tracking button only once a real URL has been pasted into its href.
  var link = document.getElementById('tracking-link');
  if (link && link.getAttribute('href').trim() !== '') {
    link.parentElement.classList.add('has-link');
  }

  // String of lights in crab red, seasoning gold, evergreen, and bay blue.
  var lights = document.querySelector('.lights');
  var colors = ['#E8313A', '#F2C230', '#3FBF5F', '#4FA3E0'];
  var bulbCount = Math.max(8, Math.floor(window.innerWidth / 55));
  for (var i = 0; i < bulbCount; i++) {
    var bulb = document.createElement('span');
    bulb.style.setProperty('--bulb', colors[i % colors.length]);
    bulb.style.animationDelay = (i % 3) * 0.6 + 's';
    lights.appendChild(bulb);
  }

  // Falling snow, with a crab mixed in now and then.
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  var snow = document.querySelector('.snow');
  var flakeCount = 40;
  for (var j = 0; j < flakeCount; j++) {
    var flake = document.createElement('span');
    var isCrab = j % 10 === 0;
    flake.textContent = isCrab ? '🦀' : '❄';
    flake.style.left = Math.random() * 100 + 'vw';
    flake.style.fontSize = (isCrab ? 1.2 : 0.6 + Math.random() * 1) + 'rem';
    flake.style.animationDuration = 8 + Math.random() * 10 + 's';
    flake.style.animationDelay = -Math.random() * 18 + 's';
    flake.style.setProperty('--drift', (Math.random() * 120 - 60) + 'px');
    snow.appendChild(flake);
  }
})();
