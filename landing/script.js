/* Kirimsu landing page interactions - vanilla JS, no dependencies. */
(function () {
  "use strict";

  var motionQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  function prefersReducedMotion() {
    return !!(motionQuery && motionQuery.matches);
  }

  /* ---------------------------------------------------------------- */
  /* 1. Mobile navigation toggle                                       */
  /* ---------------------------------------------------------------- */
  var navToggle = document.querySelector(".nav-toggle");
  var navMenu = document.getElementById("nav-menu");

  function setMenuState(open) {
    if (!navMenu || !navToggle) return;
    navMenu.classList.toggle("open", open);
    navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    navToggle.setAttribute("aria-label", open ? "Tutup menu" : "Buka menu");
  }

  function closeMenu() {
    if (!navMenu || !navToggle) return;
    if (!navMenu.classList.contains("open")) return;
    setMenuState(false);
  }

  function isMenuOpen() {
    return !!(navMenu && navMenu.classList.contains("open"));
  }

  if (navToggle && navMenu) {
    navToggle.addEventListener("click", function () {
      setMenuState(!isMenuOpen());
    });

    // Close the panel after choosing any in-page link.
    navMenu.addEventListener("click", function (event) {
      var link = event.target.closest ? event.target.closest('a[href^="#"]') : null;
      if (link) closeMenu();
    });

    // Tap or click outside the panel closes it.
    document.addEventListener("click", function (event) {
      if (!isMenuOpen()) return;
      if (navToggle.contains(event.target) || navMenu.contains(event.target)) return;
      closeMenu();
    });

    // Escape closes the panel and returns focus to the toggle.
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape" && event.key !== "Esc") return;
      if (!isMenuOpen()) return;
      closeMenu();
      navToggle.focus();
    });

    // The panel only exists on mobile: close it when resizing to desktop.
    if (typeof window.matchMedia === "function") {
      var desktopQuery = window.matchMedia("(min-width: 769px)");
      var onDesktopChange = function (event) {
        if (event.matches) closeMenu();
      };
      if (typeof desktopQuery.addEventListener === "function") {
        desktopQuery.addEventListener("change", onDesktopChange);
      } else if (typeof desktopQuery.addListener === "function") {
        desktopQuery.addListener(onDesktopChange);
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* 2. Smooth scrolling for in-page anchors                            */
  /* ---------------------------------------------------------------- */
  var anchorLinks = document.querySelectorAll('a[href^="#"]');

  Array.prototype.forEach.call(anchorLinks, function (link) {
    link.addEventListener("click", function (event) {
      var href = link.getAttribute("href");
      if (!href || href === "#") return; // nothing to scroll to

      var id = href.slice(1);
      var target = id ? document.getElementById(id) : null;
      if (!target) return; // missing target: keep default anchor behavior

      // Header sticky selalu terlihat di puncak viewport, jadi
      // scrollIntoView ke "#top" tidak menggerakkan apa pun.
      // Kembali ke atas dilakukan dengan menggulir jendela.
      var isTopTarget =
        id === "top" || target.classList.contains("site-header");
      if (isTopTarget) {
        event.preventDefault();
        window.scrollTo({
          top: 0,
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
        return;
      }

      // Reduced motion: let the browser jump instantly via the default anchor.
      if (prefersReducedMotion()) return;

      event.preventDefault();
      target.scrollIntoView({ behavior: "smooth", block: "start" });

      // Keep the URL in sync without triggering the browser's own jump.
      if (window.history && typeof window.history.pushState === "function") {
        try {
          window.history.pushState(null, "", href);
        } catch (error) {
          /* Some contexts (e.g. file://) disallow pushState - ignore. */
        }
      }
    });
  });

  /* ---------------------------------------------------------------- */
  /* 3. Active nav highlight via IntersectionObserver                   */
  /* ---------------------------------------------------------------- */
  var navLinks = navMenu
    ? Array.prototype.slice.call(navMenu.querySelectorAll('a[href^="#"]'))
    : [];

  function setActiveLink(sectionId) {
    navLinks.forEach(function (link) {
      var isActive = link.getAttribute("href") === "#" + sectionId;
      if (isActive) {
        link.setAttribute("aria-current", "true");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  if ("IntersectionObserver" in window && navLinks.length > 0) {
    var sections = document.querySelectorAll("section[id]");
    var visibleSections = {};

    var sectionObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          visibleSections[entry.target.id] = entry.isIntersecting;
        });

        // First section (in nav order) currently in the reading band wins.
        var activeId = null;
        navLinks.forEach(function (link) {
          var id = (link.getAttribute("href") || "").slice(1);
          if (!activeId && id && visibleSections[id]) activeId = id;
        });
        if (activeId) setActiveLink(activeId);
      },
      // Thin band around the middle of the viewport.
      { rootMargin: "-45% 0px -45% 0px", threshold: 0 }
    );

    Array.prototype.forEach.call(sections, function (section) {
      sectionObserver.observe(section);
    });
  }

  /* ---------------------------------------------------------------- */
  /* 4. Gentle reveal-on-scroll                                        */
  /* ---------------------------------------------------------------- */
  if ("IntersectionObserver" in window && !prefersReducedMotion()) {
    var revealTargets = document.querySelectorAll(
      ".section-head, .feature-card, .step, .faq-item"
    );

    if (revealTargets.length > 0) {
      var revealObserver = new IntersectionObserver(
        function (entries, observer) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          });
        },
        { rootMargin: "0px 0px -10% 0px", threshold: 0.1 }
      );

      Array.prototype.forEach.call(revealTargets, function (element) {
        element.classList.add("reveal");
        revealObserver.observe(element);
      });
    }
  }
})();
