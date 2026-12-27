(function() {
    // CSS styles
    var styles = `
        .wv-newsletter-container {
            background-color: #2c2c2e;
            border-radius: 12px;
            overflow: hidden;
            transition: background-color 0.2s ease;
            height: 56px;
            position: relative;
            width: 100%;
            font-family: 'Montserrat', sans-serif;
            color: #ffffff;
        }
        .wv-newsletter-container:hover {
            background-color: rgba(26, 26, 26);
        }
        .wv-newsletter-container.focused {
            box-shadow: inset 0 0 0 2px #bcbcbc;
        }
        .wv-newsletter-form {
            display: flex;
            align-items: center;
            height: 56px;
            position: relative;
        }
        .wv-newsletter-icon {
            padding: 0px 0 0px 20px;
            height: 56px;
            z-index: 1;
            display: flex;
            justify-content: center;
            align-items: center;
        }
        .wv-newsletter-icon img {
            width: 24px;
            height: 24px;
            filter: brightness(0) saturate(100%) invert(100%);
        }
        .wv-newsletter-input {
            flex-grow: 1;
            background: none;
            border: none;
            color: #ffffff;
            padding: 16px 12px;
            font-size: 16px;
            font-family: 'Montserrat', sans-serif;
            outline: none;
            position: relative;
            z-index: 1;
            transition: all 0.5s ease;
            width: 100%;
        }
        .wv-newsletter-input::placeholder {
            color: rgba(255, 255, 255, 0.7);
            transition: opacity 0.5s ease;
        }
        .wv-newsletter-button {
            background: none;
            border: none;
            color: #ffffff;
            font-size: 20px;
            padding: 16px;
            cursor: pointer;
            opacity: 0.7;
            transition: opacity 0.5s ease;
        }
        .wv-newsletter-button:hover {
            opacity: 1;
        }
        .wv-subscription-message {
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100%;
            width: 100%;
            font-weight: 500;
            opacity: 0;
            transform: translateX(-40px);
            transition: opacity 0.3s ease, transform 0.3s ease;
        }
        .wv-subscription-message.show {
            opacity: 1;
            transform: translateX(0);
        }
        input:-webkit-autofill,
        input:-webkit-autofill:hover,
        input:-webkit-autofill:focus,
        textarea:-webkit-autofill,
        textarea:-webkit-autofill:hover,
        textarea:-webkit-autofill:focus,
        select:-webkit-autofill,
        select:-webkit-autofill:hover,
        select:-webkit-autofill:focus {
            -webkit-background-clip: text;
            -webkit-text-fill-color: #ffffff;
            transition: background-color 5000s ease-in-out 0s;
        }
        .wv-newsletter-input { z-index: 1; }
        .wv-newsletter-button { z-index: 2; }
    `;

    // Create style element and append to head
    var styleElement = document.createElement('style');
    styleElement.textContent = styles;
    document.head.appendChild(styleElement);

    // HTML template for the newsletter signup form
    var template = `
        <div class="wv-newsletter-container">
            <a class="wv-newsletter-form" href="https://www.whisperingvinewine.com/newsletter" style="text-decoration:none;outline-offset:-3px">
            <span class="wv-newsletter-icon"><img src="https://mail.wvwine.co/img/email.svg" alt=""></span>
            <span class="wv-newsletter-input">Join our email list</span>
            <span class="wv-newsletter-button" aria-hidden="true">→</span>
          </a>
        </div>
    `;

    function mount() {
        document.querySelectorAll('.email-signup').forEach(function (div) {
            div.innerHTML = template;
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mount, { once: true });
    } else {
        mount();
    }
})();
