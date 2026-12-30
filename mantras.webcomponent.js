const DEFAULT_LANGUAGE = 'hu';
const DEFAULT_CATEGORY = 'general';
const DEFAULT_DURATION_MS = 8000;
const BREATH_PAUSE_MS = 180;
const ANIMATION_FAILSAFE_MS = 2000;

const DURATION_OPTIONS = [
    { value: 5000, label: '5s' },
    { value: 8000, label: '8s' },
    { value: 12000, label: '12s' },
    { value: 20000, label: '20s' },
    { value: 30000, label: '30s' },
];

let supportsDisplayTransition;

/**
 * Probes actual discrete `display` transition support (handles Firefox bug 1882408
 * where `CSS.supports('transition-behavior', 'allow-discrete')` returns true without transitioning `display`).
 */
function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
        return false;
    }
    const probe = document.createElement('div');
    probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = 'none';
    supportsDisplayTransition = getComputedStyle(probe).display === 'block';
    probe.remove();
    return supportsDisplayTransition;
}

class MantraDisplay extends HTMLElement {
    #initialized = false;
    #data = null;
    #selectedLanguage = DEFAULT_LANGUAGE;
    #selectedCategory = DEFAULT_CATEGORY;
    #cycleDuration = DEFAULT_DURATION_MS;
    #isPlaying = true;
    #isFullscreen = false;

    #cycleTimer = null;
    #breathTimer = null;
    #transitionToken = 0;

    #deck = [];
    #history = [];
    #historyIndex = -1;

    #stage = null;
    #categoryLabel = null;
    #slot = null;
    #progressFill = null;
    #langSelector = null;
    #categorySelector = null;
    #durationSelector = null;
    #prevBtn = null;
    #playPauseBtn = null;
    #fullscreenBtn = null;

    #boundKeyHandler = null;
    #boundVisibilityHandler = null;

    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
    }

    async connectedCallback() {
        if (!this.#initialized) {
            this.#buildDOM();
            this.#bindEvents();
            this.#initialized = true;
            await this.#loadMantras();
            if (this.#data) {
                this.#populateCategories();
                this.#resetCategoryDeck();
                await this.#showNext({ instant: true });
            }
        } else {
            this.#bindGlobalListeners();
            if (this.#isPlaying && this.#data) {
                this.#scheduleNextCycle();
            }
        }
    }

    disconnectedCallback() {
        this.#clearTimers();
        this.#unbindGlobalListeners();
    }

    #buildDOM() {
        const style = document.createElement('link');
        style.rel = 'stylesheet';
        style.href = new URL('./mantras.css', import.meta.url).href;

        this.#stage = document.createElement('section');
        this.#stage.className = 'mantra-stage';
        this.#stage.dataset.category = this.#selectedCategory;
        this.#stage.setAttribute('aria-label', 'Daily Mantras');

        const ambientGlow = document.createElement('div');
        ambientGlow.className = 'ambient-glow';
        ambientGlow.setAttribute('aria-hidden', 'true');

        // Top controls bar
        const controls = document.createElement('div');
        controls.className = 'controls';

        const leftGroup = document.createElement('div');
        leftGroup.className = 'controls-group';

        this.#langSelector = document.createElement('select');
        this.#langSelector.id = 'lang-selector';
        this.#langSelector.className = 'control-select';
        this.#langSelector.setAttribute('aria-label', 'Language');
        this.#langSelector.innerHTML = `
            <option value="hu">Magyar</option>
            <option value="en">English</option>
        `;
        this.#langSelector.value = this.#selectedLanguage;

        this.#categorySelector = document.createElement('select');
        this.#categorySelector.id = 'category-selector';
        this.#categorySelector.className = 'control-select';
        this.#categorySelector.setAttribute('aria-label', 'Category');

        leftGroup.append(this.#langSelector, this.#categorySelector);

        const rightGroup = document.createElement('div');
        rightGroup.className = 'controls-group';

        this.#durationSelector = document.createElement('select');
        this.#durationSelector.id = 'duration-selector';
        this.#durationSelector.className = 'control-select';
        this.#durationSelector.setAttribute('aria-label', 'Interval duration');
        for (const opt of DURATION_OPTIONS) {
            const option = document.createElement('option');
            option.value = String(opt.value);
            option.textContent = opt.label;
            this.#durationSelector.appendChild(option);
        }
        this.#durationSelector.value = String(this.#cycleDuration);

        this.#fullscreenBtn = document.createElement('button');
        this.#fullscreenBtn.type = 'button';
        this.#fullscreenBtn.id = 'fullscreen-button';
        this.#fullscreenBtn.className = 'control-btn';
        this.#fullscreenBtn.textContent = 'Fullscreen';

        rightGroup.append(this.#durationSelector, this.#fullscreenBtn);
        controls.append(leftGroup, rightGroup);

        // Centered mantra stage
        const viewport = document.createElement('div');
        viewport.className = 'mantra-viewport';

        this.#categoryLabel = document.createElement('p');
        this.#categoryLabel.className = 'mantra-category-label';

        this.#slot = document.createElement('div');
        this.#slot.className = 'mantra-slot';
        this.#slot.setAttribute('aria-live', 'off');
        this.#slot.setAttribute('aria-atomic', 'true');

        const divider = document.createElement('div');
        divider.className = 'mantra-divider';
        divider.setAttribute('aria-hidden', 'true');

        viewport.append(this.#categoryLabel, this.#slot, divider);

        // Footer progress bar & playback controls
        const footer = document.createElement('div');
        footer.className = 'stage-footer';

        const progressTrack = document.createElement('div');
        progressTrack.className = 'progress-track';
        progressTrack.setAttribute('aria-hidden', 'true');

        this.#progressFill = document.createElement('div');
        this.#progressFill.className = 'progress-fill';
        progressTrack.appendChild(this.#progressFill);

        const playbackBar = document.createElement('div');
        playbackBar.className = 'playback-bar';

        this.#prevBtn = document.createElement('button');
        this.#prevBtn.type = 'button';
        this.#prevBtn.id = 'prev-button';
        this.#prevBtn.className = 'control-btn icon-only';
        this.#prevBtn.setAttribute('aria-label', 'Previous mantra');
        this.#prevBtn.disabled = true;
        this.#prevBtn.innerHTML = '&#8592;';

        this.#playPauseBtn = document.createElement('button');
        this.#playPauseBtn.type = 'button';
        this.#playPauseBtn.id = 'play-pause-button';
        this.#playPauseBtn.className = 'control-btn';
        this.#playPauseBtn.textContent = 'Pause';

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.id = 'next-button';
        nextBtn.className = 'control-btn icon-only';
        nextBtn.setAttribute('aria-label', 'Next mantra');
        nextBtn.innerHTML = '&#8594;';

        playbackBar.append(this.#prevBtn, this.#playPauseBtn, nextBtn);
        footer.append(progressTrack, playbackBar);

        this.#stage.append(ambientGlow, controls, viewport, footer);
        this.shadowRoot.append(style, this.#stage);
    }

    #bindEvents() {
        this.#langSelector.addEventListener('change', (e) => {
            this.#selectedLanguage = e.target.value;
            this.#updateCategoryLabels();
            this.#refreshCurrentLanguage();
        });

        this.#categorySelector.addEventListener('change', (e) => {
            this.#selectedCategory = e.target.value;
            this.#stage.dataset.category = this.#selectedCategory;
            this.#updateCategoryEyebrow();
            this.#resetCategoryDeck();
            this.#showNext({ manual: true });
        });

        this.#durationSelector.addEventListener('change', (e) => {
            const nextDuration = Number.parseInt(e.target.value, 10);
            if (!Number.isNaN(nextDuration) && nextDuration >= 2000) {
                this.#cycleDuration = nextDuration;
                if (this.#isPlaying) {
                    this.#scheduleNextCycle();
                }
            }
        });

        this.#playPauseBtn.addEventListener('click', () => {
            this.#togglePlayPause();
        });

        this.#prevBtn.addEventListener('click', () => {
            this.#showPrevious();
        });

        this.shadowRoot.getElementById('next-button').addEventListener('click', () => {
            this.#showNext({ manual: true });
        });

        this.#fullscreenBtn.addEventListener('click', () => {
            this.#toggleFullscreen();
        });

        this.#bindGlobalListeners();
    }

    #bindGlobalListeners() {
        if (!this.#boundKeyHandler) {
            this.#boundKeyHandler = (e) => {
                const activeEl = this.shadowRoot.activeElement || document.activeElement;
                const tag = activeEl?.tagName;
                const isInteractiveControl = tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA';

                if (e.key === 'Escape' && this.#isFullscreen) {
                    this.#toggleFullscreen(false);
                } else if (!isInteractiveControl && e.key === 'ArrowRight') {
                    this.#showNext({ manual: true });
                } else if (!isInteractiveControl && e.key === 'ArrowLeft') {
                    this.#showPrevious();
                } else if (!isInteractiveControl && tag !== 'BUTTON' && e.code === 'Space') {
                    e.preventDefault();
                    this.#togglePlayPause();
                }
            };
            document.addEventListener('keydown', this.#boundKeyHandler);
        }

        if (!this.#boundVisibilityHandler) {
            this.#boundVisibilityHandler = () => {
                if (document.hidden) {
                    this.#clearTimers();
                    this.#progressFill.classList.add('is-paused');
                } else if (this.#isPlaying && this.#data) {
                    this.#scheduleNextCycle();
                }
            };
            document.addEventListener('visibilitychange', this.#boundVisibilityHandler);
        }
    }

    #unbindGlobalListeners() {
        if (this.#boundKeyHandler) {
            document.removeEventListener('keydown', this.#boundKeyHandler);
            this.#boundKeyHandler = null;
        }
        if (this.#boundVisibilityHandler) {
            document.removeEventListener('visibilitychange', this.#boundVisibilityHandler);
            this.#boundVisibilityHandler = null;
        }
    }

    async #loadMantras() {
        const src = this.getAttribute('src');
        if (!src) {
            this.#showStatus('Missing mantras source.');
            return;
        }

        try {
            const response = await fetch(new URL(src, import.meta.url).href);
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            this.#data = await response.json();
        } catch (error) {
            console.error('Error loading mantras:', error);
            this.#showStatus('Could not load mantras. Please try again later.');
        }
    }

    #showStatus(message) {
        this.#slot.innerHTML = '';
        const p = document.createElement('p');
        p.className = 'status-message';
        p.textContent = message;
        this.#slot.appendChild(p);
    }

    #populateCategories() {
        if (!this.#data?.categories) return;
        this.#categorySelector.innerHTML = '';

        for (const [key, value] of Object.entries(this.#data.categories)) {
            const option = document.createElement('option');
            option.value = key;
            option.textContent = value[this.#selectedLanguage] || value.en || key;
            this.#categorySelector.appendChild(option);
        }

        if (this.#data.categories[this.#selectedCategory]) {
            this.#categorySelector.value = this.#selectedCategory;
        }
        this.#stage.dataset.category = this.#selectedCategory;
        this.#updateCategoryEyebrow();
    }

    #updateCategoryLabels() {
        if (!this.#data?.categories) return;
        for (const option of this.#categorySelector.options) {
            const entry = this.#data.categories[option.value];
            if (entry) {
                option.textContent = entry[this.#selectedLanguage] || entry.en || option.value;
            }
        }
        this.#updateCategoryEyebrow();
    }

    #updateCategoryEyebrow() {
        const entry = this.#data?.categories?.[this.#selectedCategory];
        this.#categoryLabel.textContent = entry
            ? entry[this.#selectedLanguage] || entry.en || ''
            : '';
    }

    #resetCategoryDeck() {
        this.#deck = [];
        this.#history = [];
        this.#historyIndex = -1;
        this.#refillDeck();
    }

    #refillDeck(avoidItem = null) {
        const items = this.#data?.mantras?.[this.#selectedCategory] || [];
        if (items.length === 0) {
            this.#deck = [];
            return;
        }

        const shuffled = [...items];
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }

        if (avoidItem && shuffled.length > 1 && shuffled[0] === avoidItem) {
            [shuffled[0], shuffled[shuffled.length - 1]] = [shuffled[shuffled.length - 1], shuffled[0]];
        }

        this.#deck = shuffled;
    }

    #drawNextMantra() {
        if (this.#historyIndex < this.#history.length - 1) {
            this.#historyIndex += 1;
            return this.#history[this.#historyIndex];
        }

        const currentItem = this.#history[this.#historyIndex] || null;
        if (this.#deck.length === 0) {
            this.#refillDeck(currentItem);
        }

        const nextItem = this.#deck.shift();
        if (!nextItem) return null;

        this.#history.push(nextItem);
        this.#historyIndex = this.#history.length - 1;
        return nextItem;
    }

    #refreshCurrentLanguage() {
        const currentItem = this.#history[this.#historyIndex];
        if (!currentItem) return;
        const text = currentItem[this.#selectedLanguage] || currentItem.en || '';
        this.#transitionToText(text, { instant: false, manual: true });
    }

    async #showNext({ instant = false, manual = false } = {}) {
        if (!this.#data) return;
        const item = this.#drawNextMantra();
        if (!item) return;

        const text = item[this.#selectedLanguage] || item.en || '';
        await this.#transitionToText(text, { instant, manual });
    }

    async #showPrevious() {
        if (!this.#data || this.#historyIndex <= 0) return;
        this.#historyIndex -= 1;
        const item = this.#history[this.#historyIndex];
        if (!item) return;

        const text = item[this.#selectedLanguage] || item.en || '';
        await this.#transitionToText(text, { instant: false, manual: true });
    }

    async #hideElement(el) {
        if (canTransitionDisplay()) {
            el.hidden = true;
        } else {
            el.setAttribute('data-closing', '');
        }

        const animations = el.getAnimations();
        if (animations.length > 0) {
            await Promise.race([
                Promise.allSettled(animations.map((a) => a.finished)),
                new Promise((resolve) => setTimeout(resolve, ANIMATION_FAILSAFE_MS)),
            ]);
        }

        if (el.hasAttribute('data-closing')) {
            el.removeAttribute('data-closing');
            el.hidden = true;
        }
    }

    async #transitionToText(text, { instant = false, manual = false } = {}) {
        const token = ++this.#transitionToken;
        this.#clearTimers();
        this.#resetProgressBar();

        // Only announce via aria-live when user manually navigates or playback is paused
        this.#slot.setAttribute('aria-live', manual || !this.#isPlaying ? 'polite' : 'off');

        const existing = this.#slot.querySelector('.mantra-text');
        if (existing && !instant) {
            await this.#hideElement(existing);
            if (token !== this.#transitionToken) return;
            existing.remove();

            if (!manual) {
                await new Promise((resolve) => {
                    this.#breathTimer = setTimeout(resolve, BREATH_PAUSE_MS);
                });
                if (token !== this.#transitionToken) return;
            }
        } else {
            this.#slot.innerHTML = '';
        }

        const quote = document.createElement('blockquote');
        quote.className = 'mantra-text';
        quote.textContent = text;
        this.#slot.appendChild(quote);
        this.#prevBtn.disabled = this.#historyIndex <= 0;

        if (this.#isPlaying) {
            this.#scheduleNextCycle();
        }
    }

    #scheduleNextCycle() {
        this.#clearTimers();
        this.#startProgressBar();
        this.#cycleTimer = setTimeout(() => {
            this.#showNext();
        }, this.#cycleDuration);
    }

    #startProgressBar() {
        this.#progressFill.style.setProperty('--_cycle-duration', `${this.#cycleDuration}ms`);
        this.#progressFill.classList.remove('is-running', 'is-paused');
        void this.#progressFill.offsetWidth;
        this.#progressFill.classList.add('is-running');
    }

    #resetProgressBar() {
        this.#progressFill.classList.remove('is-running', 'is-paused');
    }

    #togglePlayPause() {
        this.#isPlaying = !this.#isPlaying;
        this.#playPauseBtn.textContent = this.#isPlaying ? 'Pause' : 'Play';
        this.#slot.setAttribute('aria-live', this.#isPlaying ? 'off' : 'polite');

        if (this.#isPlaying) {
            this.#scheduleNextCycle();
        } else {
            this.#clearTimers();
            this.#progressFill.classList.add('is-paused');
        }
    }

    #toggleFullscreen(forceState) {
        const nextState = typeof forceState === 'boolean' ? forceState : !this.#isFullscreen;
        this.#isFullscreen = nextState;

        const hostWrapper = document.querySelector('#mantras');
        if (hostWrapper) {
            hostWrapper.classList.toggle('fullscreen', this.#isFullscreen);
        }
        this.#stage.classList.toggle('is-fullscreen', this.#isFullscreen);
        this.#fullscreenBtn.textContent = this.#isFullscreen ? 'Exit Fullscreen' : 'Fullscreen';
    }

    #clearTimers() {
        if (this.#cycleTimer) {
            clearTimeout(this.#cycleTimer);
            this.#cycleTimer = null;
        }
        if (this.#breathTimer) {
            clearTimeout(this.#breathTimer);
            this.#breathTimer = null;
        }
    }
}

customElements.define('mantra-display', MantraDisplay);
export default MantraDisplay;
