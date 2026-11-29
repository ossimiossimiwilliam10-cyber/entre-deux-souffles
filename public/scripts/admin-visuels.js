/**
 * Visuels des annonces, dessinés dans le navigateur de l'Espace d'écriture — Blog « Entre deux souffles ».
 *
 * Carrousel 1080 × 1350 (format 4:5 accepté par Instagram et TikTok) : une page de titre avec
 * l'illustration de l'article, une page par idée clé, une page finale « lien dans la bio ». Plus
 * une image d'aperçu 1200 × 630 pour les partages de liens (Facebook, WhatsApp...).
 *
 * Mêmes couleurs, mêmes polices et même feuille que le blog : rien d'autre n'est chargé. Ce que
 * l'autrice voit ici est exactement ce qui partira.
 */
(() => {
  'use strict';

  const COLORS = {
    paper: '#F9F5EE',
    parchment: '#F2EAE0',
    ink: '#26211E',
    inkSoft: '#5C534C',
    terracotta: '#9E422E',
    border: '#E2D7C9',
  };
  const SERIF = 'Georgia, "Palatino Linotype", "Book Antiqua", serif';
  const SANS = '"Segoe UI", system-ui, -apple-system, sans-serif';
  const LEAF = 'M4 20C6 13 11 7 20 4C18 12 13 18 4 20Z';
  const STEM = 'M4 20C9 15 14 10 19 5';
  const SLIDE = { w: 1080, h: 1350 };
  const PREVIEW = { w: 1200, h: 630 };

  function loadImage(src) {
    return new Promise((resolve) => {
      if (!src) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function wrapLines(ctx, text, maxWidth) {
    const lines = [];
    for (const paragraph of String(text || '').split('\n')) {
      const words = paragraph.split(/\s+/).filter(Boolean);
      let line = '';
      for (const word of words) {
        const attempt = line ? `${line} ${word}` : word;
        if (ctx.measureText(attempt).width <= maxWidth || !line) {
          line = attempt;
        } else {
          lines.push(line);
          line = word;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  /** La plus grande taille de police (de maxSize à minSize) pour laquelle le texte tient. */
  function fitText(ctx, text, { font, maxWidth, maxHeight, lineHeight, maxSize, minSize }) {
    for (let size = maxSize; size >= minSize; size -= 2) {
      ctx.font = font(size);
      const lines = wrapLines(ctx, text, maxWidth);
      if (lines.length * size * lineHeight <= maxHeight) {
        return { size, lines };
      }
    }
    ctx.font = font(minSize);
    const lines = wrapLines(ctx, text, maxWidth);
    const maxLines = Math.max(1, Math.floor(maxHeight / (minSize * lineHeight)));
    if (lines.length > maxLines) {
      lines.length = maxLines;
      lines[maxLines - 1] = `${lines[maxLines - 1].replace(/[\s,;:.!?]+\S*$/, '')}…`;
    }
    return { size: minSize, lines };
  }

  function drawLines(ctx, lines, x, y, size, lineHeight) {
    lines.forEach((line, index) => ctx.fillText(line, x, y + index * size * lineHeight));
    return y + lines.length * size * lineHeight;
  }

  function drawLeaf(ctx, x, y, size, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 24, size / 24);
    ctx.strokeStyle = color;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.8;
    ctx.stroke(new Path2D(LEAF));
    ctx.lineWidth = 1.4;
    ctx.stroke(new Path2D(STEM));
    ctx.restore();
  }

  function drawCover(ctx, img, x, y, w, h) {
    if (!img) {
      ctx.fillStyle = COLORS.parchment;
      ctx.fillRect(x, y, w, h);
      return;
    }
    const scale = Math.max(w / img.width, h / img.height);
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
  }

  function frame(ctx, w, h) {
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 3;
    ctx.strokeRect(36, 36, w - 72, h - 72);
  }

  function footer(ctx, w, h, blogTitle, pageLabel) {
    drawLeaf(ctx, 84, h - 122, 44, COLORS.terracotta);
    ctx.fillStyle = COLORS.terracotta;
    ctx.font = `30px ${SERIF}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(blogTitle, 142, h - 100);
    if (pageLabel) {
      ctx.fillStyle = COLORS.inkSoft;
      ctx.font = `26px ${SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(pageLabel, w - 84, h - 100);
      ctx.textAlign = 'left';
    }
    ctx.textBaseline = 'alphabetic';
  }

  function newCanvas({ w, h }) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return { canvas, ctx: canvas.getContext('2d') };
  }

  function coverSlide(img, { title, theme, blogTitle, page }) {
    const { canvas, ctx } = newCanvas(SLIDE);
    frame(ctx, SLIDE.w, SLIDE.h);
    drawCover(ctx, img, 36, 36, SLIDE.w - 72, 640);
    ctx.fillStyle = COLORS.terracotta;
    ctx.font = `600 28px ${SANS}`;
    ctx.fillText(String(theme || 'Nouveau carnet').toUpperCase(), 84, 762);
    ctx.fillStyle = COLORS.ink;
    const fitted = fitText(ctx, title, {
      font: (size) => `bold ${size}px ${SERIF}`,
      maxWidth: SLIDE.w - 168,
      maxHeight: 360,
      lineHeight: 1.18,
      maxSize: 72,
      minSize: 44,
    });
    drawLines(ctx, fitted.lines, 84, 762 + 30 + fitted.size, fitted.size, 1.18);
    footer(ctx, SLIDE.w, SLIDE.h, blogTitle, page);
    return canvas;
  }

  function ideaSlide({ titre, texte, blogTitle, page }) {
    const { canvas, ctx } = newCanvas(SLIDE);
    frame(ctx, SLIDE.w, SLIDE.h);
    drawLeaf(ctx, 84, 120, 56, COLORS.terracotta);
    ctx.fillStyle = COLORS.terracotta;
    const head = fitText(ctx, titre, {
      font: (size) => `bold ${size}px ${SERIF}`,
      maxWidth: SLIDE.w - 168,
      maxHeight: 250,
      lineHeight: 1.15,
      maxSize: 66,
      minSize: 44,
    });
    const afterHead = drawLines(ctx, head.lines, 84, 260, head.size, 1.15);
    ctx.fillStyle = COLORS.border;
    ctx.fillRect(84, afterHead + 10, 160, 4);
    ctx.fillStyle = COLORS.ink;
    const areaTop = afterHead + 90;
    const areaHeight = SLIDE.h - areaTop - 220;
    const body = fitText(ctx, texte, {
      font: (size) => `${size}px ${SERIF}`,
      maxWidth: SLIDE.w - 168,
      maxHeight: areaHeight,
      lineHeight: 1.45,
      maxSize: 50,
      minSize: 32,
    });
    // Un texte court se place au tiers de l'espace libre plutôt que collé au titre.
    const blockHeight = body.lines.length * body.size * 1.45;
    const offset = Math.max(0, (areaHeight - blockHeight) / 3);
    drawLines(ctx, body.lines, 84, areaTop + offset + body.size, body.size, 1.45);
    footer(ctx, SLIDE.w, SLIDE.h, blogTitle, page);
    return canvas;
  }

  function finalSlide({ blogTitle, tagline, page }) {
    const { canvas, ctx } = newCanvas(SLIDE);
    frame(ctx, SLIDE.w, SLIDE.h);
    drawLeaf(ctx, SLIDE.w / 2 - 60, 300, 120, COLORS.terracotta);
    ctx.textAlign = 'center';
    ctx.fillStyle = COLORS.ink;
    ctx.font = `bold 68px ${SERIF}`;
    ctx.fillText('Lire le carnet', SLIDE.w / 2, 560);
    ctx.fillText('en entier', SLIDE.w / 2, 645);
    ctx.fillStyle = COLORS.terracotta;
    ctx.font = `600 40px ${SANS}`;
    ctx.fillText('Lien dans la bio', SLIDE.w / 2, 740);
    ctx.fillStyle = COLORS.inkSoft;
    const fitted = fitText(ctx, tagline || '', {
      font: (size) => `italic ${size}px ${SERIF}`,
      maxWidth: SLIDE.w - 260,
      maxHeight: 220,
      lineHeight: 1.4,
      maxSize: 34,
      minSize: 26,
    });
    drawLines(ctx, fitted.lines, SLIDE.w / 2, 860, fitted.size, 1.4);
    ctx.textAlign = 'left';
    footer(ctx, SLIDE.w, SLIDE.h, blogTitle, page);
    return canvas;
  }

  // « de » élidé devant une voyelle ou un h : « Un carnet d’Anne Princesse ».
  function deNom(name) {
    return /^[aeiouyhàâäéèêëîïôöùûüÿæœ]/i.test(name) ? `d’${name}` : `de ${name}`;
  }

  function previewCard(img, { title, blogTitle, authorName }) {
    const { canvas, ctx } = newCanvas(PREVIEW);
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(0, 0, PREVIEW.w, PREVIEW.h);
    drawCover(ctx, img, 660, 0, 540, PREVIEW.h);
    drawLeaf(ctx, 64, 70, 40, COLORS.terracotta);
    ctx.fillStyle = COLORS.terracotta;
    ctx.font = `30px ${SERIF}`;
    ctx.fillText(blogTitle, 116, 104);
    ctx.fillStyle = COLORS.ink;
    const fitted = fitText(ctx, title, {
      font: (size) => `bold ${size}px ${SERIF}`,
      maxWidth: 540,
      maxHeight: 330,
      lineHeight: 1.18,
      maxSize: 60,
      minSize: 36,
    });
    drawLines(ctx, fitted.lines, 64, 190 + fitted.size, fitted.size, 1.18);
    ctx.fillStyle = COLORS.inkSoft;
    ctx.font = `26px ${SANS}`;
    ctx.fillText(`Un carnet ${deNom(authorName)}`, 64, PREVIEW.h - 64);
    return canvas;
  }

  function toBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('image impossible'))), 'image/jpeg', 0.9);
    });
  }

  /**
   * Dessine toutes les images d'une annonce. Renvoie [{ nom, role, blob, largeur, hauteur,
   * apercuUrl }] : diapo-1 (titre), diapo-2… (idées), diapo-N (fin), puis l'aperçu de partage.
   */
  async function renderAll({ article, site, diapositives }) {
    const blogTitle = (site && site.blogTitle) || 'Entre deux souffles';
    const categories = site && Array.isArray(site.categories) ? site.categories : [];
    const category = categories.find((cat) => cat && cat.slug === article.category);
    const img = await loadImage(article.cover && article.cover.imageUrl);
    const ideas = Array.isArray(diapositives) ? diapositives : [];
    const total = ideas.length + 2;
    const canvases = [
      { nom: 'diapo-1', role: 'diapositive', canvas: coverSlide(img, { title: article.title, theme: category && category.label, blogTitle, page: `1/${total}` }) },
      ...ideas.map((idea, index) => ({
        nom: `diapo-${index + 2}`,
        role: 'diapositive',
        canvas: ideaSlide({ titre: idea.titre, texte: idea.texte, blogTitle, page: `${index + 2}/${total}` }),
      })),
      { nom: `diapo-${total}`, role: 'diapositive', canvas: finalSlide({ blogTitle, tagline: site && site.tagline, page: `${total}/${total}` }) },
      { nom: 'apercu', role: 'apercu', canvas: previewCard(img, { title: article.title, blogTitle, authorName: (site && site.authorName) || 'Anne Princesse' }) },
    ];
    const out = [];
    for (const item of canvases) {
      const blob = await toBlob(item.canvas);
      out.push({
        nom: item.nom,
        role: item.role,
        blob,
        largeur: item.canvas.width,
        hauteur: item.canvas.height,
        apercuUrl: URL.createObjectURL(blob),
      });
    }
    return out;
  }

  window.EdsVisuels = { renderAll };
})();
