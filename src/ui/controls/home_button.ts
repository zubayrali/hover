/**
 * Bottom-left Home button shown inside the PDF / EPUB reader.
 * Navigates straight to the full-screen Home / Library page (`?home=1`).
 */
export class HomeButton {
  button: HTMLButtonElement;

  constructor() {
    this.button = document.createElement("button");
    this.button.className = "home-button";
    this.button.title = "Home — Library & History";
    this.button.setAttribute("aria-label", "Open Home Library");
    this.button.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 10.5 12 3l9 7.5"/>
        <path d="M5.5 9.5V21h13V9.5"/>
        <path d="M9.5 21v-6h5v6"/>
      </svg>
    `;
    this.button.addEventListener("click", () => {
      window.location.href = `${window.location.pathname}?home=1`;
    });
    document.body.appendChild(this.button);
  }
}
