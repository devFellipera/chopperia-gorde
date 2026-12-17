
(() => {
  "use strict";

  // ==========================================
  // CONFIGURAÇÃO
  // ==========================================

  const cfg = window.GORDE_CONFIG || {};
  const STORAGE_KEY = "gorde_delivery_state";
  const MAX_CART_ITEMS = 10;

  const valid =
    typeof cfg.supabaseUrl === "string" &&
    cfg.supabaseUrl.startsWith("https://") &&
    cfg.supabaseUrl.includes(".supabase.co") &&
    typeof cfg.supabaseAnonKey === "string" &&
    cfg.supabaseAnonKey.trim().length > 20;

  const sb = valid && window.supabase
    ? window.supabase.createClient(
        cfg.supabaseUrl,
        cfg.supabaseAnonKey
      )
    : null;

  const $ = id => document.getElementById(id);

  let checkoutInProgress = false;

  let products = [];
  let cart = [];
  let category = "Todos";
  let savedScroll = 0;
  let restoringPage = false;

  let appliedCoupon = null;
  let savedCouponCode = "";
  let couponRequest = 0;
  let productsLoadRequest = 0;

  // ==========================================
  // FUNÇÕES GERAIS
  // ==========================================

  const money = value =>
    Number(value || 0).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL"
    });

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[char]));
  }

  function getSubtotal() {
    return cart.reduce(
      (sum, item) =>
        sum + Number(item.price) * item.quantity,
      0
    );
  }

  function getCartCount() {
    return cart.reduce(
      (total, item) => total + item.quantity,
      0
    );
  }

  function getCouponItems() {
    return cart.map(item => ({
      product_id: Number(item.id),
      quantity: Number(item.quantity)
    }));
  }

  function showCouponMessage(message, type = "") {
    const element = $("couponMessage");

    if (!element) return;

    element.textContent = message;
    element.className = "fine-print";

    if (type) {
      element.classList.add(type);
    }
  }

  // ==========================================
  // SALVAR ESTADO
  // ==========================================

  function saveState() {
    try {
      const state = {
        category,
        search: $("search")?.value || "",
        scroll: window.scrollY,
        couponCode: appliedCoupon?.code || savedCouponCode || "",
        cart: cart.map(item => ({
          id: item.id,
          quantity: item.quantity
        }))
      };

      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(state)
      );

    } catch (error) {
      console.warn("Erro ao salvar estado:", error);
    }
  }

  function loadSavedState() {
    try {
      const saved = JSON.parse(
        localStorage.getItem(STORAGE_KEY) || "{}"
      );

      category = saved.category || "Todos";
      savedScroll = Number(saved.scroll) || 0;
      savedCouponCode = saved.couponCode || "";

      if ($("search")) {
        $("search").value = saved.search || "";
      }

      return Array.isArray(saved.cart)
        ? saved.cart
        : [];

    } catch (error) {
      console.warn("Erro ao recuperar estado:", error);
      return [];
    }
  }

  const savedCart = loadSavedState();

  // ==========================================
  // RESTAURAR CARRINHO
  // ==========================================

  function restoreCart() {
    let restoredCount = 0;

    cart = savedCart
      .map(savedItem => {
        const product = products.find(
          item => String(item.id) === String(savedItem.id)
        );

        if (!product) return null;

        let quantity = Math.max(
          1,
          Math.floor(Number(savedItem.quantity) || 1)
        );

        const remaining = MAX_CART_ITEMS - restoredCount;

        if (remaining <= 0) return null;

        quantity = Math.min(quantity, remaining);
        restoredCount += quantity;

        return {
          ...product,
          quantity
        };
      })
      .filter(Boolean);

    renderCart();
  }

  // ==========================================
  // RESTAURAR POSIÇÃO DA PÁGINA
  // ==========================================

  function restorePagePosition() {
    restoringPage = true;

    requestAnimationFrame(() => {
      window.scrollTo({
        top: savedScroll,
        behavior: "auto"
      });

      requestAnimationFrame(() => {
        restoringPage = false;
        saveState();
      });
    });
  }

  if ("scrollRestoration" in history) {
    history.scrollRestoration = "manual";
  }

  window.addEventListener("scroll", () => {
    if (!restoringPage) {
      saveState();
    }
  }, { passive: true });

  window.addEventListener("beforeunload", saveState);

  // ==========================================
  // VALIDAR CUPOM NO SUPABASE
  // ==========================================

  async function applyCoupon(code, silent = false) {
    const normalizedCode = String(code || "")
      .trim()
      .toUpperCase();

    if (!normalizedCode) {
      couponRequest++;
      appliedCoupon = null;
      savedCouponCode = "";

      showCouponMessage("Digite um cupom.", "error");
      renderCart();

      return false;
    }

    if (!sb) {
      showCouponMessage(
        "Erro na conexão com o sistema.",
        "error"
      );

      return false;
    }

    if (!cart.length) {
      couponRequest++;
      appliedCoupon = null;
      savedCouponCode = "";

      showCouponMessage(
        "Adicione produtos antes de aplicar o cupom.",
        "error"
      );

      renderCart();
      return false;
    }

    const couponItems = getCouponItems();

    if (
      !couponItems.length ||
      couponItems.some(item =>
        !Number.isInteger(item.product_id) ||
        item.product_id <= 0 ||
        !Number.isInteger(item.quantity) ||
        item.quantity <= 0
      )
    ) {
      couponRequest++;
      appliedCoupon = null;
      savedCouponCode = "";

      showCouponMessage(
        "Não foi possível identificar os produtos do carrinho.",
        "error"
      );

      renderCart();
      return false;
    }

    const requestId = ++couponRequest;
    const button = $("applyCoupon");

    if (button) {
      button.disabled = true;
      button.textContent = "VALIDANDO...";
    }

    if (!silent) {
      showCouponMessage("Verificando cupom...");
    }

    try {
      const { data, error } = await sb.rpc(
        "validate_coupon",
        {
          p_code: normalizedCode,
          p_items: couponItems
        }
      );

      if (requestId !== couponRequest) {
        return false;
      }

      if (error) {
        console.error("Erro ao validar cupom:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code
        });

        appliedCoupon = null;
        savedCouponCode = "";

        showCouponMessage(
          "Não foi possível consultar o cupom.",
          "error"
        );

        renderCart();
        return false;
      }

      if (!data || data.valid !== true) {
        appliedCoupon = null;
        savedCouponCode = "";

        showCouponMessage(
          data?.message || "Cupom inválido.",
          "error"
        );

        renderCart();
        return false;
      }

      const discount = Number(data.discount);

      if (!Number.isFinite(discount) || discount <= 0) {
        appliedCoupon = null;
        savedCouponCode = "";

        showCouponMessage(
          "Este cupom não gerou desconto.",
          "error"
        );

        renderCart();
        return false;
      }

      appliedCoupon = {
        code: normalizedCode,
        discount: Math.min(
          discount,
          getSubtotal()
        )
      };

      savedCouponCode = normalizedCode;

      if ($("couponCode")) {
        $("couponCode").value = normalizedCode;
      }

      showCouponMessage(
        `${data.message || "Cupom aplicado!"} Você economizou ${money(appliedCoupon.discount)}.`,
        "success"
      );

      renderCart();

      return true;

    } catch (error) {
      console.error("Falha na validação do cupom:", error);

      if (requestId === couponRequest) {
        appliedCoupon = null;
        savedCouponCode = "";

        showCouponMessage(
          "Erro ao consultar o cupom.",
          "error"
        );

        renderCart();
      }

      return false;

    } finally {
      if (requestId === couponRequest && button) {
        button.disabled = false;
        button.textContent = "APLICAR";
      }
    }
  }

  // ==========================================
  // REVALIDAR CUPOM QUANDO O CARRINHO MUDA
  // ==========================================

  function revalidateAppliedCoupon() {
    const code = appliedCoupon?.code;

    // Invalida qualquer consulta anterior
    couponRequest++;

    if (!code) return;

    if (!cart.length) {
      appliedCoupon = null;
      savedCouponCode = "";

      showCouponMessage(
        "Adicione produtos para usar o cupom.",
        "error"
      );

      renderCart();
      return;
    }

    applyCoupon(code, true);
  }

  // ==========================================
  // BOTÃO APLICAR CUPOM
  // ==========================================

  if ($("applyCoupon")) {
    $("applyCoupon").onclick = () => {
      applyCoupon($("couponCode")?.value || "");
    };
  }

  if ($("couponCode")) {
    $("couponCode").addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();

        applyCoupon(
          $("couponCode").value
        );
      }
    });

    $("couponCode").addEventListener("input", () => {
      if (
        appliedCoupon &&
        $("couponCode").value.trim().toUpperCase() !== appliedCoupon.code
      ) {
        couponRequest++;
        appliedCoupon = null;
        savedCouponCode = "";

        showCouponMessage(
          "Aplique novamente para validar o novo código."
        );

        renderCart();
      }
    });
  }

  // ==========================================
  // CARREGAR PRODUTOS
  // ==========================================

  async function loadProducts() {
    if (!sb) {
      if ($("products")) {
        $("products").innerHTML =
          '<p class="muted">Erro na configuração do Supabase.</p>';
      }

      return;
    }

    const requestId = ++productsLoadRequest;

    if ($("products")) {
      $("products").innerHTML =
        '<p class="muted">Carregando produtos...</p>';
    }

    try {
      const { data, error } = await sb
        .from("products")
        .select(`
          id,
          name,
          description,
          category,
          price,
          image_url
        `)
        .eq("available", true)
        .order("category")
        .order("name");

      if (requestId !== productsLoadRequest) return;

      if (error) {
        throw error;
      }

      products = data || [];

      const categoryExists = products.some(
        product => product.category === category
      );

      if (category !== "Todos" && !categoryExists) {
        category = "Todos";
      }

      renderCategories();
      renderProducts();
      restoreCart();
      restorePagePosition();

      if (savedCouponCode && cart.length) {
        if ($("couponCode")) {
          $("couponCode").value = savedCouponCode;
        }

        await applyCoupon(savedCouponCode, true);

      } else if ($("couponCode")) {
        $("couponCode").value = "";
      }

    } catch (error) {
      if (requestId !== productsLoadRequest) return;

      console.error("Erro ao carregar produtos:", error);

      if ($("products")) {
        $("products").innerHTML = `
          <p class="muted">
            Erro ao carregar produtos.
          </p>
          <p class="muted">
            ${esc(error.message || "Verifique sua conexão.")}
          </p>
        `;
      }
    }
  }

  // ==========================================
  // CATEGORIAS
  // ==========================================

  function renderCategories() {
    if (!$("categories")) return;

    const categories = [
      "Todos",
      ...new Set(
        products
          .map(product => product.category)
          .filter(Boolean)
      )
    ];

    $("categories").innerHTML = categories
      .map(cat => `
        <button
          class="${category === cat ? "active" : ""}"
          data-category="${esc(cat)}"
          type="button"
        >
          ${esc(cat)}
        </button>
      `)
      .join("");

    $("categories")
      .querySelectorAll("[data-category]")
      .forEach(button => {
        button.onclick = () => {
          category = button.dataset.category;

          renderCategories();
          renderProducts();
          saveState();
        };
      });
  }

  // ==========================================
  // PRODUTOS - LAYOUT ESTILO KEETA
  // ==========================================

  function renderProducts() {
    if (!$("products")) return;

    const search = $("search")?.value
      .trim()
      .toLowerCase() || "";

    const filtered = products.filter(product => {
      const matchesCategory =
        category === "Todos" ||
        product.category === category;

      const matchesSearch =
        String(product.name || "").toLowerCase().includes(search) ||
        String(product.category || "").toLowerCase().includes(search) ||
        String(product.description || "").toLowerCase().includes(search);

      return matchesCategory && matchesSearch;
    });

    if (!filtered.length) {
      $("products").innerHTML =
        '<p class="muted">Nenhum produto encontrado.</p>';

      return;
    }

    $("products").innerHTML = filtered
      .map(product => `
        <article class="product-card">

          <div class="product-image">
            ${
              product.image_url
                ? `<img
                    src="${esc(product.image_url)}"
                    alt="${esc(product.name)}"
                    loading="lazy"
                    decoding="async"
                    width="116"
                    height="116"
                  >`
                : '<span class="no-product-image">SEM FOTO</span>'
            }

            <button
              class="product-add"
              data-add="${esc(product.id)}"
              type="button"
              aria-label="Adicionar ${esc(product.name)} ao carrinho"
              ${checkoutInProgress ? "disabled" : ""}
            >
              +
            </button>
          </div>

          <div class="product-info">
            <small>${esc(product.category || "")}</small>

            <h3>${esc(product.name)}</h3>

            <p>${esc(product.description || "")}</p>

            <div class="product-bottom">
              <strong>${money(product.price)}</strong>
            </div>
          </div>

        </article>
      `)
      .join("");

    $("products")
      .querySelectorAll("[data-add]")
      .forEach(button => {
        button.onclick = () => {
          addToCart(button.dataset.add);
        };
      });
  }

  // ==========================================
  // ADICIONAR PRODUTO
  // ==========================================

  function addToCart(id) {
    if (checkoutInProgress) return;

    if (getCartCount() >= MAX_CART_ITEMS) {
      alert("Limite máximo de 10 itens por pedido.");
      return;
    }

    const product = products.find(
      item => String(item.id) === String(id)
    );

    if (!product) return;

    const item = cart.find(
      cartItem => String(cartItem.id) === String(id)
    );

    if (item) {
      item.quantity++;
    } else {
      cart.push({
        ...product,
        quantity: 1
      });
    }

    renderCart();
    revalidateAppliedCoupon();
  }

  // ==========================================
  // RENDERIZAR CARRINHO
  // ==========================================

  function renderCart() {
    const count = getCartCount();

    const subtotal = getSubtotal();
    const fee = Number(cfg.deliveryFee) || 0;

    const discount = Math.min(
      Number(appliedCoupon?.discount) || 0,
      subtotal
    );

    const total = Math.max(
      0,
      subtotal - discount + fee
    );

    if ($("cartBar")) {
      $("cartBar").hidden = count === 0;
    }

    if ($("cartCount")) {
      $("cartCount").textContent = `${count} itens`;
    }

    if ($("cartTotal")) {
      $("cartTotal").textContent = money(subtotal);
    }

    if ($("cartItems")) {
      $("cartItems").innerHTML = cart
        .map(item => `
          <div class="cart-item">
            <div>
              <b>${esc(item.name)}</b>
              <small>${money(item.price)} × ${item.quantity}</small>
            </div>

            <div>
              <button
                data-minus="${esc(item.id)}"
                type="button"
                ${checkoutInProgress ? "disabled" : ""}
              >−</button>

              <button
                data-plus="${esc(item.id)}"
                type="button"
                ${checkoutInProgress || count >= MAX_CART_ITEMS ? "disabled" : ""}
              >+</button>
            </div>
          </div>
        `)
        .join("");

      $("cartItems")
        .querySelectorAll("[data-minus]")
        .forEach(button => {
          button.onclick = () => {
            changeQuantity(button.dataset.minus, -1);
          };
        });

      $("cartItems")
        .querySelectorAll("[data-plus]")
        .forEach(button => {
          button.onclick = () => {
            changeQuantity(button.dataset.plus, 1);
          };
        });
    }

    if ($("subtotal")) {
      $("subtotal").textContent = money(subtotal);
    }

    if ($("delivery")) {
      $("delivery").textContent = money(fee);
    }

    if ($("discount")) {
      $("discount").textContent = `- ${money(discount)}`;
    }

    if ($("discountRow")) {
      $("discountRow").hidden = discount <= 0;
    }

    if ($("grandTotal")) {
      $("grandTotal").textContent = money(total);
    }

    saveState();
  }

  // ==========================================
  // ALTERAR QUANTIDADE
  // ==========================================

  function changeQuantity(id, amount) {
    if (checkoutInProgress) return;

    const item = cart.find(
      product => String(product.id) === String(id)
    );

    if (!item) return;

    if (amount > 0 && getCartCount() >= MAX_CART_ITEMS) {
      alert("Limite máximo de 10 itens por pedido.");
      return;
    }

    item.quantity += amount;

    if (item.quantity <= 0) {
      cart = cart.filter(
        product => String(product.id) !== String(id)
      );
    }

    renderCart();
    revalidateAppliedCoupon();
  }

  // ==========================================
  // PESQUISA
  // ==========================================

  if ($("search")) {
    $("search").addEventListener("input", () => {
      renderProducts();
      saveState();
    });
  }

  // ==========================================
  // ABRIR E FECHAR CARRINHO
  // ==========================================

  if ($("openCart")) {
    $("openCart").onclick = () => {
      if ($("cartModal")) {
        $("cartModal").hidden = false;
      }
    };
  }

  if ($("closeCart")) {
    $("closeCart").onclick = () => {
      if ($("cartModal")) {
        $("cartModal").hidden = true;
      }
    };
  }

  // ==========================================
  // FINALIZAR PEDIDO
  // ==========================================

  if ($("checkoutForm")) {
    $("checkoutForm").onsubmit = async event => {
      event.preventDefault();

      if (checkoutInProgress) return;

      checkoutInProgress = true;

      const submitButton = $("checkoutForm")
        .querySelector('[type="submit"]');

      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = "REGISTRANDO PEDIDO...";
      }

      let whatsappWindow = null;

      try {
        if (!cart.length) {
          throw new Error("Seu carrinho está vazio.");
        }

        if (getCartCount() > MAX_CART_ITEMS) {
          throw new Error(
            "Limite máximo de 10 itens por pedido."
          );
        }

        const name = $("customerName").value.trim();
        const address = $("customerAddress").value.trim();
        const payment = $("payment").value;
        const notes = $("notes").value.trim();

        if (!name || !address) {
          throw new Error(
            "Preencha seu nome e endereço."
          );
        }

        const phone = String(cfg.whatsapp || "")
          .replace(/\D/g, "");

        if (!phone) {
          throw new Error(
            "Configure o WhatsApp no config.js."
          );
        }

        if (!sb) {
          throw new Error(
            "Não foi possível conectar ao banco de dados."
          );
        }

        // Abre a janela antes de qualquer await
        // para reduzir o risco de bloqueio do navegador.
        whatsappWindow = window.open("about:blank", "_blank");

        // Congela os dados do pedido
        const orderCart = cart.map(item => ({
          ...item
        }));

        const orderSubtotal = orderCart.reduce(
          (sum, item) =>
            sum + Number(item.price) * item.quantity,
          0
        );

        // Revalida o cupom antes de registrar
        if (appliedCoupon) {
          const couponCode = appliedCoupon.code;

          const validCoupon = await applyCoupon(
            couponCode,
            true
          );

          if (!validCoupon) {
            throw new Error(
              "Não foi possível confirmar seu cupom. Verifique o código e tente novamente."
            );
          }
        }

        const subtotal = orderSubtotal;
        const fee = Number(cfg.deliveryFee) || 0;

        const discount = Math.min(
          Number(appliedCoupon?.discount) || 0,
          subtotal
        );

        const total = Math.max(
          0,
          subtotal - discount + fee
        );

        const orderItems = orderCart.map(item => ({
          product_id: Number(item.id),
          name: item.name,
          price: Number(item.price),
          quantity: Number(item.quantity)
        }));

        // Registra o pedido no Supabase
        const { data, error } = await sb.rpc(
          "create_delivery_order",
          {
            p_customer_name: name,
            p_customer_address: address,
            p_payment_method: payment,
            p_items: orderItems,
            p_subtotal: subtotal,
            p_discount: discount,
            p_delivery_fee: fee,
            p_total: total,
            p_coupon_code: appliedCoupon?.code || null,
            p_notes: notes || null
          }
        );

        if (error) {
          throw error;
        }

        const orderNumber = data?.order_number;

        if (!orderNumber) {
          throw new Error(
            "O banco não retornou o número do pedido."
          );
        }

        // Monta a mensagem do WhatsApp
        let message =
          `*PEDIDO #${orderNumber} - CHOPPERIA GORDE*\n\n`;

        message += `*Cliente:* ${name}\n`;
        message += `*Endereço:* ${address}\n\n`;

        message += `*PRODUTOS:*\n`;

        orderCart.forEach(item => {
          message += `${item.quantity}x ${item.name} - ${money(item.price * item.quantity)}\n`;
        });

        message += `\nSubtotal: ${money(subtotal)}`;

        if (appliedCoupon && discount > 0) {
          message += `\nCupom: ${appliedCoupon.code}`;
          message += `\nDesconto: - ${money(discount)}`;
        }

        message += `\nEntrega: ${money(fee)}`;
        message += `\n*TOTAL: ${money(total)}*`;
        message += `\nPagamento: ${payment}`;

        if (notes) {
          message += `\nObservações: ${notes}`;
        }

        message += `\n\n*Número do pedido: #${orderNumber}*`;

        const whatsappUrl =
          `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;

        if (whatsappWindow) {
          whatsappWindow.location.href = whatsappUrl;
        } else {
          window.location.href = whatsappUrl;
        }

        // Limpa o estado do carrinho após registrar
        cart = [];
        appliedCoupon = null;
        savedCouponCode = "";
        couponRequest++;

        if ($("couponCode")) {
          $("couponCode").value = "";
        }

        showCouponMessage("");
        renderCart();

        alert(
          `Pedido #${orderNumber} registrado com sucesso!`
        );

      } catch (error) {
        console.error("Erro ao registrar pedido:", error);

        if (whatsappWindow) {
          whatsappWindow.close();
        }

        alert(
          error.message ||
          "Não foi possível registrar seu pedido. Tente novamente."
        );

      } finally {
        checkoutInProgress = false;

        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = "FINALIZAR PEDIDO";
        }

        renderProducts();
        renderCart();
      }
    };
  }

  // ==========================================
  // INICIAR SISTEMA
  // ==========================================

  loadProducts();

  console.log("✅ DeliveryGorde carregado com sucesso!");

})();
