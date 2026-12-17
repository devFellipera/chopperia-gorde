
(() => {
  "use strict";

  // =====================================================
  // 1. CONFIGURAÇÃO E CONEXÃO COM SUPABASE
  // =====================================================

  const cfg = window.GORDE_CONFIG || {};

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

  // =====================================================
  // 2. VARIÁVEIS GLOBAIS
  // =====================================================

  let products = [];
  let coupons = [];
  let orders = [];

  let selectedCategory = "all";
  let couponCategoryMap = new Map();

  const PRODUCT_IMAGE_BUCKET = "gorde-produtos";
  const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

  const ORDER_STATUSES = [
    "Novo",
    "Em preparo",
    "Saiu para entrega",
    "Finalizado",
    "Cancelado"
  ];

  let selectedImageFile = null;
  let previewObjectUrl = null;

  let productsLoadSequence = 0;
  let couponsLoadSequence = 0;
  let ordersLoadSequence = 0;

  let productSaving = false;
  let couponSaving = false;

  let dashboardPeriod = "today";

  // =====================================================
  // 3. FUNÇÕES AUXILIARES
  // =====================================================

  function msg(text) {
    alert(text);
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[char]));
  }

  function money(value) {
    const number = Number(value || 0);

    return number.toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL"
    });
  }

  function normalizeCategory(value) {
    return String(value || "")
      .trim()
      .toLocaleLowerCase("pt-BR");
  }

  function localDateTime(value) {
    if (!value) return "";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "";

    const offset = date.getTimezoneOffset() * 60000;

    return new Date(date.getTime() - offset)
      .toISOString()
      .slice(0, 16);
  }

  function formatDate(value) {
    if (!value) return "Data não informada";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return "Data inválida";
    }

    return date.toLocaleString("pt-BR", {
      dateStyle: "short",
      timeStyle: "short"
    });
  }

  function setButtonLoading(button, loading, text = "") {
    if (!button) return;

    if (loading) {
      if (!button.dataset.originalText) {
        button.dataset.originalText = button.textContent;
      }

      button.disabled = true;

      if (text) {
        button.textContent = text;
      }
    } else {
      button.disabled = false;

      if (button.dataset.originalText) {
        button.textContent = button.dataset.originalText;
        delete button.dataset.originalText;
      }
    }
  }

  // =====================================================
  // 4. FOTOS DOS PRODUTOS
  // =====================================================

  function clearImagePreview() {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }

    const preview = $("pImagePreview");
    const image = $("pImagePreviewImg");

    if (preview) preview.hidden = true;
    if (image) image.src = "";
  }

  function showImagePreview(url) {
    const preview = $("pImagePreview");
    const image = $("pImagePreviewImg");

    if (!preview || !image || !url) {
      clearImagePreview();
      return;
    }

    image.src = url;
    preview.hidden = false;
  }

  function handleImageSelection(event) {
    const file = event.target.files?.[0];

    if (!file) return;

    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif"
    ];

    if (!allowedTypes.includes(file.type)) {
      msg("Formato inválido. Utilize JPG, PNG, WEBP ou GIF.");

      event.target.value = "";
      selectedImageFile = null;

      return;
    }

    if (file.size > MAX_IMAGE_SIZE) {
      msg("A imagem deve ter no máximo 5 MB.");

      event.target.value = "";
      selectedImageFile = null;

      return;
    }

    selectedImageFile = file;

    if ($("pImage")) {
      $("pImage").value = "";
    }

    clearImagePreview();

    previewObjectUrl = URL.createObjectURL(file);

    showImagePreview(previewObjectUrl);
  }

  async function uploadProductImage(file) {
    if (!sb) {
      throw new Error("Supabase não conectado.");
    }

    const extensions = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif"
    };

    const extension = extensions[file.type];

    if (!extension) {
      throw new Error("Formato de imagem não permitido.");
    }

    if (file.size > MAX_IMAGE_SIZE) {
      throw new Error("A imagem ultrapassa o limite de 5 MB.");
    }

    const uniqueId =
      typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const fileName = `${Date.now()}-${uniqueId}.${extension}`;

    const { error } = await sb.storage
      .from(PRODUCT_IMAGE_BUCKET)
      .upload(fileName, file, {
        cacheControl: "3600",
        contentType: file.type,
        upsert: false
      });

    if (error) {
      throw new Error("Erro ao enviar foto: " + error.message);
    }

    const { data } = sb.storage
      .from(PRODUCT_IMAGE_BUCKET)
      .getPublicUrl(fileName);

    if (!data?.publicUrl) {
      throw new Error("Não foi possível obter a URL da foto.");
    }

    return data.publicUrl;
  }

  if ($("pImageFile")) {
    $("pImageFile").addEventListener(
      "change",
      handleImageSelection
    );
  }

  if ($("pImage")) {
    $("pImage").addEventListener("input", () => {
      selectedImageFile = null;

      if ($("pImageFile")) {
        $("pImageFile").value = "";
      }

      clearImagePreview();

      const url = $("pImage").value.trim();

      if (url) {
        showImagePreview(url);
      }
    });
  }

  // =====================================================
  // 5. SESSÃO E AUTORIZAÇÃO ADMINISTRATIVA
  // =====================================================

  async function verifyAdminAccess() {
    if (!sb) {
      return {
        authorized: false,
        error: "Erro na configuração do Supabase. Confira o config.js."
      };
    }

    const { data: userData, error: userError } =
      await sb.auth.getUser();

    if (userError) {
      return {
        authorized: false,
        error:
          "Não foi possível verificar sua sessão: " +
          userError.message
      };
    }

    const user = userData?.user;

    if (!user) {
      return {
        authorized: false,
        error: "Faça login para acessar o painel."
      };
    }

    const { data: adminRecord, error: adminError } = await sb
      .from("store_admins")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (adminError) {
      console.error("Erro ao verificar administrador:", adminError);

      return {
        authorized: false,
        error:
          "Não foi possível confirmar sua autorização. " +
          "Verifique a tabela store_admins e suas políticas RLS. " +
          adminError.message
      };
    }

    if (!adminRecord) {
      await sb.auth.signOut();

      return {
        authorized: false,
        error:
          "Acesso negado. Esta conta não está autorizada " +
          "no painel administrativo."
      };
    }

    return { authorized: true };
  }

  function showLoginPanel() {
    const dashboardPanel = $("dashboard");
    const loginPanel = $("loginPanel");

    if (dashboardPanel) {
      dashboardPanel.hidden = true;
    }

    if (loginPanel) {
      loginPanel.hidden = false;
    }
  }

  async function session() {
    showLoginPanel();

    if (!sb) {
      msg("Erro na configuração do Supabase. Confira o config.js.");
      return;
    }

    const { data, error } = await sb.auth.getSession();

    if (error) {
      msg("Erro ao verificar a sessão: " + error.message);
      return;
    }

    if (data.session) {
      await show();
    }
  }

  async function show() {
    showLoginPanel();

    const access = await verifyAdminAccess();

    if (!access.authorized) {
      showLoginPanel();

      if (access.error) {
        msg(access.error);
      }

      return false;
    }

    const loginPanel = $("loginPanel");
    const dashboardPanel = $("dashboard");

    if (!loginPanel || !dashboardPanel) {
      console.error("Estrutura HTML do painel não encontrada.");

      msg(
        "Erro na estrutura do admin.html. " +
        "Confira os IDs loginPanel e dashboard."
      );

      return false;
    }

    loginPanel.hidden = true;
    dashboardPanel.hidden = false;

    await Promise.all([
      loadProducts(),
      loadCoupons(),
      loadOrders()
    ]);

    activateTab(
      localStorage.getItem("gorde_admin_tab") || "dashboard",
      false
    );

    return true;
  }

  // =====================================================
  // 6. NAVEGAÇÃO ENTRE ABAS
  // =====================================================

  function activateTab(tab, refreshOrders = true) {
    const validTabs = [
      "dashboard",
      "products",
      "coupons",
      "orders"
    ];

    const selectedTab = validTabs.includes(tab)
      ? tab
      : "dashboard";

    document.querySelectorAll("[data-tab]").forEach(button => {
      const isActive = button.dataset.tab === selectedTab;

      button.classList.toggle("active", isActive);
      button.setAttribute("aria-selected", String(isActive));
    });

    const sections = {
      dashboard: $("dashboardOverview"),
      products: $("productsSection"),
      coupons: $("couponsSection"),
      orders: $("ordersSection")
    };

    Object.entries(sections).forEach(([name, section]) => {
      if (section) {
        section.hidden = name !== selectedTab;
      }
    });

    localStorage.setItem("gorde_admin_tab", selectedTab);

    if (selectedTab === "orders" && refreshOrders) {
      loadOrders();
    }

    if (selectedTab === "dashboard") {
      renderDashboard();
    }
  }

  document.querySelectorAll("[data-tab]").forEach(button => {
    button.addEventListener("click", () => {
      activateTab(button.dataset.tab);
    });
  });

  // =====================================================
  // 7. PRODUTOS - CARREGAR
  // =====================================================

  async function loadProducts() {
    if (!sb) return;

    const requestId = ++productsLoadSequence;

    const { data, error } = await sb
      .from("products")
      .select(`
        id,
        name,
        description,
        category,
        price,
        image_url,
        available
      `)
      .order("category")
      .order("name");

    if (requestId !== productsLoadSequence) return;

    if (error) {
      console.error("Erro ao carregar produtos:", error);
      msg("Erro ao carregar produtos: " + error.message);
      return;
    }

    products = data || [];

    renderProducts();
    renderCouponCategoryOptions();
  }

  // =====================================================
  // 8. PRODUTOS - EXIBIR
  // =====================================================

  function renderProducts() {
    const filter = $("categoryFilter");

    if (!filter) return;

    const categoriesMap = new Map();

    products.forEach(product => {
      const category = String(product.category || "").trim();

      if (category) {
        const key = normalizeCategory(category);

        if (!categoriesMap.has(key)) {
          categoriesMap.set(key, category);
        }
      }
    });

    const categories = [...categoriesMap.entries()]
      .sort((a, b) =>
        a[1].localeCompare(b[1], "pt-BR")
      );

    if (
      selectedCategory !== "all" &&
      !categoriesMap.has(selectedCategory)
    ) {
      selectedCategory = "all";
    }

    filter.innerHTML = `
      <option value="all">Todas as categorias</option>
      ${categories.map(([key, category]) => `
        <option value="${esc(key)}">${esc(category)}</option>
      `).join("")}
    `;

    filter.value = selectedCategory;

    renderFilteredProducts();
  }

  function renderFilteredProducts() {
    const container = $("adminProducts");

    if (!container) return;

    const filtered = selectedCategory === "all"
      ? products
      : products.filter(product =>
          normalizeCategory(product.category) === selectedCategory
        );

    container.innerHTML = filtered.length
      ? filtered.map(product => `
          <div class="admin-product">
            <div>
              <b>${esc(product.name)}</b>

              <small>
                ${esc(product.category)}
                · ${money(product.price)}
                · ${product.available ? "Disponível" : "Indisponível"}
              </small>
            </div>

            <div class="admin-actions">
              <button
                data-edit-product="${esc(product.id)}"
                class="secondary small"
                type="button"
              >Editar</button>

              <button
                data-delete-product="${esc(product.id)}"
                class="danger small"
                type="button"
              >Excluir</button>
            </div>
          </div>
        `).join("")
      : '<p class="muted">Nenhum produto encontrado nesta categoria.</p>';

    container.querySelectorAll("[data-edit-product]")
      .forEach(button => {
        button.onclick = () =>
          editProduct(button.dataset.editProduct);
      });

    container.querySelectorAll("[data-delete-product]")
      .forEach(button => {
        button.onclick = () =>
          deleteProduct(button.dataset.deleteProduct);
      });
  }

  function editProduct(id) {
    const product = products.find(item =>
      String(item.id) === String(id)
    );

    if (!product) return;

    clearImagePreview();

    selectedImageFile = null;

    if ($("productId")) $("productId").value = product.id;
    if ($("pName")) $("pName").value = product.name || "";
    if ($("pCategory")) $("pCategory").value = product.category || "";
    if ($("pPrice")) $("pPrice").value = product.price;
    if ($("pDescription")) {
      $("pDescription").value = product.description || "";
    }
    if ($("pImage")) $("pImage").value = product.image_url || "";
    if ($("pAvailable")) $("pAvailable").checked = product.available;

    if ($("pImageFile")) {
      $("pImageFile").value = "";
    }

    if (product.image_url) {
      showImagePreview(product.image_url);
    }

    if ($("formTitle")) {
      $("formTitle").textContent = "Editar produto";
    }

    window.scrollTo({
      top: 0,
      behavior: "smooth"
    });
  }

  function clearProductForm() {
    const form = $("productForm");

    if (!form) return;

    form.reset();

    if ($("productId")) $("productId").value = "";
    if ($("pAvailable")) $("pAvailable").checked = true;

    selectedImageFile = null;

    if ($("pImageFile")) {
      $("pImageFile").value = "";
    }

    clearImagePreview();

    if ($("formTitle")) {
      $("formTitle").textContent = "Adicionar produto";
    }
  }

  if ($("clearForm")) {
    $("clearForm").addEventListener("click", clearProductForm);
  }

  if ($("categoryFilter")) {
    $("categoryFilter").addEventListener("change", event => {
      selectedCategory = event.target.value;
      renderFilteredProducts();
    });
  }

  // =====================================================
  // 9. PRODUTOS - SALVAR
  // =====================================================

  if ($("productForm")) {
    $("productForm").addEventListener("submit", async event => {
      event.preventDefault();

      if (!sb || productSaving) return;

      const row = {
        name: $("pName").value.trim(),
        category: $("pCategory").value.trim(),
        price: Number($("pPrice").value),
        description: $("pDescription").value.trim(),
        image_url: $("pImage").value.trim() || null,
        available: $("pAvailable").checked
      };

      if (
        !row.name ||
        !row.category ||
        !Number.isFinite(row.price) ||
        row.price <= 0
      ) {
        msg("Preencha nome, categoria e preço válido.");
        return;
      }

      const id = $("productId").value;
      const button = $("productForm").querySelector('[type="submit"]');

      productSaving = true;
      setButtonLoading(button, true, "SALVANDO...");

      try {
        if (selectedImageFile) {
          if (button) button.textContent = "ENVIANDO FOTO...";

          row.image_url = await uploadProductImage(selectedImageFile);
        }

        if (button) button.textContent = "SALVANDO PRODUTO...";

        const result = id
          ? await sb.from("products")
              .update(row)
              .eq("id", id)
              .select("id")
              .maybeSingle()
          : await sb.from("products")
              .insert(row)
              .select("id")
              .single();

        if (result.error) {
          throw new Error(result.error.message);
        }

        if (!result.data) {
          throw new Error(
            "Nenhum produto foi salvo. Verifique as permissões."
          );
        }

        clearProductForm();

        await loadProducts();

        msg("Produto salvo com sucesso!");

      } catch (error) {
        console.error("Erro ao salvar produto:", error);

        msg("Erro ao salvar produto: " + error.message);

      } finally {
        productSaving = false;
        setButtonLoading(button, false);
      }
    });
  }

  async function deleteProduct(id) {
    if (!sb || !confirm("Excluir este produto?")) return;

    const { data, error } = await sb
      .from("products")
      .delete()
      .eq("id", id)
      .select("id");

    if (error) {
      msg("Erro ao excluir: " + error.message);
      return;
    }

    if (!data || !data.length) {
      msg("Produto não excluído. Verifique as permissões.");
      return;
    }

    await loadProducts();

    msg("Produto excluído com sucesso!");
  }

  // =====================================================
  // 10. CUPONS - CATEGORIAS
  // =====================================================

  function getProductCategories() {
    const categories = new Map();

    products.forEach(product => {
      const category = String(product.category || "").trim();

      if (!category) return;

      const key = normalizeCategory(category);

      if (!categories.has(key)) {
        categories.set(key, category);
      }
    });

    return [...categories.values()]
      .sort((a, b) =>
        a.localeCompare(b, "pt-BR")
      );
  }

  function renderCouponCategoryOptions(selectedCategories = []) {
    const list = $("couponCategoriesList");
    const picker = $("couponCategoryPicker");
    const applyAll = $("cApplyToAll");

    if (!list || !picker || !applyAll) return;

    picker.hidden = applyAll.checked;

    if (applyAll.checked) {
      list.innerHTML = "";
      return;
    }

    const categories = getProductCategories();

    if (!categories.length) {
      list.innerHTML = `
        <p class="muted">
          Nenhuma categoria encontrada nos produtos.
        </p>
      `;
      return;
    }

    const selected = new Set(
      selectedCategories.map(normalizeCategory)
    );

    list.innerHTML = categories.map(category => `
      <label class="check-label coupon-category-option-label">
        <input
          type="checkbox"
          class="coupon-category-option"
          value="${esc(category)}"
          ${selected.has(normalizeCategory(category)) ? "checked" : ""}
        >

        <span>${esc(category)}</span>
      </label>
    `).join("");
  }

  if ($("cApplyToAll")) {
    $("cApplyToAll").addEventListener("change", () => {
      renderCouponCategoryOptions();
    });
  }

  // =====================================================
  // 11. CUPONS - CARREGAR
  // =====================================================

  async function loadCoupons() {
    if (!sb) return;

    const requestId = ++couponsLoadSequence;

    const { data, error } = await sb
      .from("coupons")
      .select(`
        id,
        code,
        influencer_name,
        discount_type,
        discount_value,
        commission_percent,
        min_order,
        max_discount,
        usage_limit,
        usage_count,
        expires_at,
        active,
        apply_to_all,
        created_at
      `)
      .order("created_at", { ascending: false });

    if (requestId !== couponsLoadSequence) return;

    if (error) {
      const container = $("adminCoupons");

      if (container) {
        container.innerHTML = `
          <p class="muted">
            Não foi possível carregar os cupons.
            Confira se executou o SQL.
          </p>
        `;
      }

      console.error("Erro ao carregar cupons:", error);

      return;
    }

    coupons = data || [];

    const { data: links, error: linksError } = await sb
      .from("coupon_categories")
      .select("coupon_id, category");

    if (requestId !== couponsLoadSequence) return;

    if (linksError) {
      const container = $("adminCoupons");

      if (container) {
        container.innerHTML = `
          <p class="muted">
            Cupons carregados, mas não foi possível carregar as categorias.
          </p>
          <p class="muted">${esc(linksError.message)}</p>
        `;
      }

      console.error("Erro ao carregar categorias:", linksError);

      return;
    }

    couponCategoryMap = new Map();

    (links || []).forEach(link => {
      const couponId = String(link.coupon_id);

      if (!couponCategoryMap.has(couponId)) {
        couponCategoryMap.set(couponId, []);
      }

      couponCategoryMap.get(couponId).push(link.category);
    });

    renderCoupons();
  }

  // =====================================================
  // 12. CUPONS - EXIBIR
  // =====================================================

  function renderCoupons() {
    const container = $("adminCoupons");

    if (!container) return;

    container.innerHTML = coupons.length
      ? coupons.map(coupon => {
          const discount = coupon.discount_type === "percentage"
            ? `${Number(coupon.discount_value)}%`
            : money(coupon.discount_value);

          const usage = coupon.usage_limit
            ? `${coupon.usage_count || 0} / ${coupon.usage_limit} usos`
            : `${coupon.usage_count || 0} usos`;

          const expired = coupon.expires_at &&
            new Date(coupon.expires_at) < new Date();

          const status = !coupon.active
            ? "Inativo"
            : expired
              ? "Expirado"
              : "Ativo";

          const selectedCategories =
            couponCategoryMap.get(String(coupon.id)) || [];

          const categoryRule = coupon.apply_to_all !== false
            ? "Todas as categorias"
            : selectedCategories.length
              ? selectedCategories.join(", ")
              : "Nenhuma categoria selecionada";

          return `
            <div class="admin-product">
              <div>
                <b>${esc(coupon.code)}</b>

                <small>
                  Influenciador: ${esc(coupon.influencer_name)}
                  · Desconto: ${discount}
                  · Comissão: ${Number(coupon.commission_percent)}%
                </small>

                <small>
                  Pedido mínimo: ${money(coupon.min_order)}
                  · ${usage}
                  · ${status}
                </small>

                <small>
                  Categorias permitidas: ${esc(categoryRule)}
                </small>
              </div>

              <div class="admin-actions">
                <button
                  data-edit-coupon="${esc(coupon.id)}"
                  class="secondary small"
                  type="button"
                >Editar</button>

                <button
                  data-toggle-coupon="${esc(coupon.id)}"
                  class="secondary small"
                  type="button"
                >${coupon.active ? "Desativar" : "Ativar"}</button>

                <button
                  data-delete-coupon="${esc(coupon.id)}"
                  class="danger small"
                  type="button"
                >Excluir</button>
              </div>
            </div>
          `;
        }).join("")
      : '<p class="muted">Nenhum cupom cadastrado ainda.</p>';

    container.querySelectorAll("[data-edit-coupon]")
      .forEach(button => {
        button.onclick = () =>
          editCoupon(button.dataset.editCoupon);
      });

    container.querySelectorAll("[data-toggle-coupon]")
      .forEach(button => {
        button.onclick = () =>
          toggleCoupon(button.dataset.toggleCoupon);
      });

    container.querySelectorAll("[data-delete-coupon]")
      .forEach(button => {
        button.onclick = () =>
          deleteCoupon(button.dataset.deleteCoupon);
      });
  }

  // =====================================================
  // 13. CUPONS - EDITAR
  // =====================================================

  function editCoupon(id) {
    const coupon = coupons.find(item =>
      String(item.id) === String(id)
    );

    if (!coupon) return;

    $("couponId").value = coupon.id;
    $("cCode").value = coupon.code || "";
    $("cInfluencer").value = coupon.influencer_name || "";
    $("cDiscountType").value = coupon.discount_type || "percentage";
    $("cDiscountValue").value = coupon.discount_value;
    $("cCommission").value = coupon.commission_percent;
    $("cMinOrder").value = coupon.min_order;
    $("cMaxDiscount").value = coupon.max_discount ?? "";
    $("cUsageLimit").value = coupon.usage_limit ?? "";
    $("cExpiresAt").value = localDateTime(coupon.expires_at);
    $("cActive").checked = coupon.active;

    $("cApplyToAll").checked = coupon.apply_to_all !== false;

    renderCouponCategoryOptions(
      couponCategoryMap.get(String(coupon.id)) || []
    );

    $("couponFormTitle").textContent = "Editar cupom";

    activateTab("coupons");

    $("couponForm").scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
  }

  // =====================================================
  // 14. CUPONS - LIMPAR
  // =====================================================

  function clearCouponForm() {
    const form = $("couponForm");

    if (!form) return;

    form.reset();

    $("couponId").value = "";

    $("cDiscountType").value = "percentage";
    $("cDiscountValue").value = 10;
    $("cCommission").value = 20;
    $("cMinOrder").value = 30;

    $("cActive").checked = true;
    $("cApplyToAll").checked = true;

    renderCouponCategoryOptions();

    $("couponFormTitle").textContent = "Criar cupom";
  }

  if ($("clearCouponForm")) {
    $("clearCouponForm").addEventListener("click", clearCouponForm);
  }

  // =====================================================
  // 15. CUPONS - SALVAR
  // =====================================================

  if ($("couponForm")) {
    $("couponForm").addEventListener("submit", async event => {
      event.preventDefault();

      if (!sb || couponSaving) return;

      const code = $("cCode").value.trim().toUpperCase();
      const influencer = $("cInfluencer").value.trim();
      const discountType = $("cDiscountType").value;
      const discountValue = Number($("cDiscountValue").value);
      const commission = Number($("cCommission").value);
      const minOrder = Number($("cMinOrder").value);

      const maxDiscount = $("cMaxDiscount").value === ""
        ? null
        : Number($("cMaxDiscount").value);

      const usageLimit = $("cUsageLimit").value === ""
        ? null
        : Number($("cUsageLimit").value);

      const expiresInput = $("cExpiresAt").value;
      const applyToAll = $("cApplyToAll").checked;

      const selectedCategories = [
        ...document.querySelectorAll(
          "#couponCategoriesList .coupon-category-option:checked"
        )
      ].map(input => input.value.trim());

      if (!code || !influencer) {
        msg("Informe o código e o nome do influenciador.");
        return;
      }

      if (!Number.isFinite(discountValue) || discountValue <= 0) {
        msg("Informe um desconto válido.");
        return;
      }

      if (
        discountType !== "percentage" &&
        discountType !== "fixed"
      ) {
        msg("Tipo de desconto inválido.");
        return;
      }

      if (
        discountType === "percentage" &&
        discountValue > 100
      ) {
        msg("O desconto percentual não pode ultrapassar 100%.");
        return;
      }

      if (
        !Number.isFinite(commission) ||
        commission < 0 ||
        commission > 100
      ) {
        msg("A comissão deve ficar entre 0% e 100%.");
        return;
      }

      if (!Number.isFinite(minOrder) || minOrder < 0) {
        msg("Informe um pedido mínimo válido.");
        return;
      }

      if (
        maxDiscount !== null &&
        (!Number.isFinite(maxDiscount) || maxDiscount <= 0)
      ) {
        msg("O desconto máximo precisa ser maior que zero.");
        return;
      }

      if (
        usageLimit !== null &&
        (!Number.isInteger(usageLimit) || usageLimit < 1)
      ) {
        msg("O limite de utilizações deve ser um número inteiro maior que zero.");
        return;
      }

      let expiresAt = null;

      if (expiresInput) {
        const date = new Date(expiresInput);

        if (Number.isNaN(date.getTime())) {
          msg("A data de validade é inválida.");
          return;
        }

        expiresAt = date.toISOString();
      }

      if (!applyToAll && selectedCategories.length === 0) {
        msg("Selecione pelo menos uma categoria para este cupom.");
        return;
      }

      const row = {
        code,
        influencer_name: influencer,
        discount_type: discountType,
        discount_value: discountValue,
        commission_percent: commission,
        min_order: minOrder,
        max_discount: maxDiscount,
        usage_limit: usageLimit,
        expires_at: expiresAt,
        active: $("cActive").checked,
        apply_to_all: applyToAll
      };

      const id = $("couponId").value;
      const button = $("couponForm").querySelector('[type="submit"]');

      couponSaving = true;
      setButtonLoading(button, true, "SALVANDO CUPOM...");

      try {
        const result = id
          ? await sb.from("coupons")
              .update(row)
              .eq("id", id)
              .select()
              .maybeSingle()
          : await sb.from("coupons")
              .insert(row)
              .select()
              .single();

        if (result.error) {
          if (result.error.code === "23505") {
            throw new Error(
              "Esse código já está cadastrado. Escolha outro."
            );
          }

          throw new Error(result.error.message);
        }

        if (!result.data) {
          throw new Error(
            "Nenhum cupom foi salvo ou atualizado. Verifique as permissões."
          );
        }

        const couponId = result.data.id;

        const { error: deleteError } = await sb
          .from("coupon_categories")
          .delete()
          .eq("coupon_id", couponId);

        if (deleteError) {
          throw new Error(
            "Cupom salvo, mas não foi possível atualizar as categorias: " +
            deleteError.message
          );
        }

        if (!applyToAll) {
          const links = selectedCategories.map(category => ({
            coupon_id: couponId,
            category
          }));

          const { error: insertError } = await sb
            .from("coupon_categories")
            .insert(links);

          if (insertError) {
            throw new Error(
              "Cupom salvo, mas houve erro ao vincular as categorias: " +
              insertError.message
            );
          }
        }

        clearCouponForm();

        await loadCoupons();

        msg("Cupom salvo com sucesso!");

      } catch (error) {
        console.error("Erro ao salvar cupom:", error);

        msg("Erro ao salvar cupom: " + error.message);

        await loadCoupons();

      } finally {
        couponSaving = false;
        setButtonLoading(button, false);
      }
    });
  }

  // =====================================================
  // 16. CUPONS - ATIVAR E DESATIVAR
  // =====================================================

  async function toggleCoupon(id) {
    if (!sb) return;

    const coupon = coupons.find(item =>
      String(item.id) === String(id)
    );

    if (!coupon) return;

    const action = coupon.active ? "desativar" : "ativar";

    if (!confirm(`Deseja ${action} o cupom ${coupon.code}?`)) {
      return;
    }

    const { error } = await sb
      .from("coupons")
      .update({ active: !coupon.active })
      .eq("id", id);

    if (error) {
      msg("Erro ao alterar cupom: " + error.message);
      return;
    }

    await loadCoupons();

    msg(`Cupom ${coupon.active ? "desativado" : "ativado"} com sucesso!`);
  }

  // =====================================================
  // 17. CUPONS - EXCLUIR
  // =====================================================

  async function deleteCoupon(id) {
    if (!sb) return;

    const coupon = coupons.find(item =>
      String(item.id) === String(id)
    );

    if (!coupon) return;

    if (!confirm(`Excluir definitivamente o cupom ${coupon.code}?`)) {
      return;
    }

    const { data, error } = await sb
      .from("coupons")
      .delete()
      .eq("id", id)
      .select("id");

    if (error) {
      msg("Erro ao excluir cupom: " + error.message);
      return;
    }

    if (!data || !data.length) {
      msg("Cupom não excluído. Verifique as permissões.");
      return;
    }

    await loadCoupons();

    msg("Cupom excluído com sucesso!");
  }

  // =====================================================
  // 18. PEDIDOS - CARREGAR
  // =====================================================

  async function loadOrders() {
    if (!sb) return;

    const requestId = ++ordersLoadSequence;
    const container = $("adminOrders");

    if (container) {
      container.innerHTML =
        '<p class="muted">Carregando pedidos...</p>';
    }

    const { data, error } = await sb
      .from("orders")
      .select(`
        id,
        order_number,
        month_key,
        created_at,
        status,
        is_test,
        customer_name,
        customer_address,
        payment_method,
        items,
        subtotal,
        discount,
        coupon_code,
        delivery_fee,
        total,
        notes
      `)
      .order("created_at", { ascending: false });

    if (requestId !== ordersLoadSequence) return;

    if (error) {
      console.error("Erro ao carregar pedidos:", error);

      if (container) {
        container.innerHTML = `
          <p class="muted">
            Não foi possível carregar os pedidos.
            Verifique as permissões da tabela orders.
          </p>
          <p class="muted">${esc(error.message)}</p>
        `;
      }

      return;
    }

    orders = data || [];

    renderOrders();
    renderDashboard();
  }

  // =====================================================
  // 19. PEDIDOS - EXIBIR
  // =====================================================

  function renderOrders() {
    const container = $("adminOrders");

    if (!container) return;

    const statusFilter = $("orderStatusFilter")?.value || "all";
    const typeFilter = $("orderTypeFilter")?.value || "all";

    let filtered = [...orders];

    if (statusFilter !== "all") {
      filtered = filtered.filter(order =>
        order.status === statusFilter
      );
    }

    if (typeFilter === "normal") {
      filtered = filtered.filter(order => !order.is_test);
    }

    if (typeFilter === "test") {
      filtered = filtered.filter(order => order.is_test);
    }

    if (!filtered.length) {
      container.innerHTML = `
        <p class="muted">
          Nenhum pedido encontrado com esses filtros.
        </p>
      `;

      return;
    }

    container.innerHTML = filtered.map(order => {
      const items = Array.isArray(order.items)
        ? order.items
        : [];

      const itemsHtml = items.length
        ? items.map(item => `
            <div class="order-item">
              <span>
                ${Number(item.quantity) || 0}x
                ${esc(item.name)}
              </span>

              <b>
                ${money(
                  (Number(item.price) || 0) *
                  (Number(item.quantity) || 0)
                )}
              </b>
            </div>
          `).join("")
        : '<p class="muted">Itens não disponíveis.</p>';

      const statusOptions = ORDER_STATUSES.map(status => `
        <option
          value="${esc(status)}"
          ${order.status === status ? "selected" : ""}
        >
          ${esc(status)}
        </option>
      `).join("");

      return `
        <article class="admin-order">

          <div class="admin-order-header">
            <div>
              <h3>
                PEDIDO #${esc(order.order_number)}
              </h3>

              <small>
                ${esc(order.month_key || "")}
                · ${formatDate(order.created_at)}
              </small>
            </div>

            <div class="admin-order-labels">
              <span class="order-status">
                ${esc(order.status)}
              </span>

              ${order.is_test
                ? '<span class="order-test">TESTE</span>'
                : '<span class="order-normal">NORMAL</span>'
              }
            </div>
          </div>

          <div class="admin-order-customer">
            <p><b>Cliente:</b> ${esc(order.customer_name)}</p>
            <p><b>Endereço:</b> ${esc(order.customer_address)}</p>
            <p><b>Pagamento:</b> ${esc(order.payment_method)}</p>
          </div>

          <div class="admin-order-items">
            <b>PRODUTOS</b>
            ${itemsHtml}
          </div>

          <div class="admin-order-totals">
            <p>
              <span>Subtotal</span>
              <b>${money(order.subtotal)}</b>
            </p>

            ${Number(order.discount) > 0 ? `
              <p>
                <span>
                  Desconto ${order.coupon_code
                    ? `(${esc(order.coupon_code)})`
                    : ""
                  }
                </span>

                <b>- ${money(order.discount)}</b>
              </p>
            ` : ""}

            <p>
              <span>Entrega</span>
              <b>${money(order.delivery_fee)}</b>
            </p>

            <p class="order-grand-total">
              <span>TOTAL</span>
              <b>${money(order.total)}</b>
            </p>
          </div>

          ${order.notes ? `
            <div class="admin-order-notes">
              <b>Observações:</b>
              ${esc(order.notes)}
            </div>
          ` : ""}

          <div class="admin-order-change">
            <label>
              Alterar status do pedido

              <select
                class="order-status-select"
                data-order-status="${esc(order.id)}"
              >
                ${statusOptions}
              </select>
            </label>
          </div>

        </article>
      `;
    }).join("");

    container.querySelectorAll("[data-order-status]")
      .forEach(select => {
        select.addEventListener("change", () => {
          updateOrderStatus(
            select.dataset.orderStatus,
            select.value,
            select
          );
        });
      });
  }

  // =====================================================
  // 20. PEDIDOS - ATUALIZAR STATUS
  // =====================================================

  async function updateOrderStatus(id, newStatus, select) {
    if (!sb || !select) return;

    if (!ORDER_STATUSES.includes(newStatus)) {
      msg("Status inválido.");
      await loadOrders();
      return;
    }

    const order = orders.find(item =>
      String(item.id) === String(id)
    );

    if (!order) {
      msg("Pedido não encontrado.");
      await loadOrders();
      return;
    }

    if (order.status === newStatus) return;

    select.disabled = true;

    try {
      const { data, error } = await sb
        .from("orders")
        .update({ status: newStatus })
        .eq("id", id)
        .select("id")
        .maybeSingle();

      if (error) {
        throw new Error(error.message);
      }

      if (!data) {
        throw new Error(
          "Nenhum pedido foi atualizado. Verifique as permissões."
        );
      }

      await loadOrders();

      msg(
        `Pedido #${order.order_number} atualizado para "${newStatus}".`
      );

    } catch (error) {
      console.error("Erro ao atualizar pedido:", error);

      msg("Não foi possível atualizar o pedido: " + error.message);

      await loadOrders();
    }
  }

  if ($("refreshOrders")) {
    $("refreshOrders").addEventListener("click", loadOrders);
  }

  if ($("orderStatusFilter")) {
    $("orderStatusFilter").addEventListener("change", renderOrders);
  }

  if ($("orderTypeFilter")) {
    $("orderTypeFilter").addEventListener("change", renderOrders);
  }

  // =====================================================
  // 21. DASHBOARD - PERÍODO
  // =====================================================

  function getDashboardPeriodOrders() {
    const now = new Date();
    const start = new Date(now);

    if (dashboardPeriod === "today") {
      start.setHours(0, 0, 0, 0);
    } else if (dashboardPeriod === "7") {
      start.setDate(start.getDate() - 6);
      start.setHours(0, 0, 0, 0);
    } else {
      start.setDate(start.getDate() - 29);
      start.setHours(0, 0, 0, 0);
    }

    return orders.filter(order => {
      if (order.is_test) return false;

      const date = new Date(order.created_at);

      return (
        !Number.isNaN(date.getTime()) &&
        date >= start &&
        date <= now
      );
    });
  }

  // =====================================================
  // 22. DASHBOARD - INDICADORES
  // =====================================================

  function renderDashboard() {
    const revenueElement = $("dashRevenue");
    const ordersElement = $("dashOrders");
    const averageElement = $("dashAverage");
    const activeElement = $("dashActive");

    if (
      !revenueElement ||
      !ordersElement ||
      !averageElement ||
      !activeElement
    ) {
      return;
    }

    const periodOrders = getDashboardPeriodOrders();

    const validOrders = periodOrders.filter(order =>
      order.status !== "Cancelado"
    );

    const revenue = validOrders.reduce(
      (total, order) => total + Number(order.total || 0),
      0
    );

    const salesCount = validOrders.length;
    const average = salesCount ? revenue / salesCount : 0;

    const active = orders.filter(order =>
      !order.is_test &&
      ["Novo", "Em preparo", "Saiu para entrega"].includes(order.status)
    ).length;

    revenueElement.textContent = money(revenue);
    ordersElement.textContent = String(salesCount);
    averageElement.textContent = money(average);
    activeElement.textContent = String(active);

    renderDashboardChart(validOrders);
    renderDashboardTopProducts(validOrders);
    renderDashboardRecentOrders(periodOrders);
    renderDashboardStatuses(periodOrders);
  }

  // =====================================================
  // 23. DASHBOARD - GRÁFICO
  // =====================================================

  function renderDashboardChart(periodOrders) {
    const container = $("dashChart");

    if (!container) return;

    const now = new Date();
    const buckets = [];

    if (dashboardPeriod === "today") {
      for (let hour = 0; hour < 24; hour += 3) {
        buckets.push({
          label: `${String(hour).padStart(2, "0")}h`,
          start: hour,
          end: hour + 3,
          value: 0
        });
      }

      periodOrders.forEach(order => {
        const date = new Date(order.created_at);
        const hour = date.getHours();

        const bucket = buckets.find(item =>
          hour >= item.start && hour < item.end
        );

        if (bucket) {
          bucket.value += Number(order.total || 0);
        }
      });

    } else {
      const days = dashboardPeriod === "7" ? 7 : 30;

      for (let i = days - 1; i >= 0; i--) {
        const date = new Date(now);

        date.setDate(date.getDate() - i);
        date.setHours(0, 0, 0, 0);

        buckets.push({
          label: date.toLocaleDateString("pt-BR", {
            day: "2-digit",
            month: "2-digit"
          }),
          dateKey: date.toDateString(),
          value: 0
        });
      }

      periodOrders.forEach(order => {
        const date = new Date(order.created_at);

        const dateKey = new Date(
          date.getFullYear(),
          date.getMonth(),
          date.getDate()
        ).toDateString();

        const bucket = buckets.find(item =>
          item.dateKey === dateKey
        );

        if (bucket) {
          bucket.value += Number(order.total || 0);
        }
      });
    }

    const maxValue = Math.max(
      ...buckets.map(item => item.value),
      1
    );

    container.innerHTML = `
      <div class="dashboard-chart">
        ${buckets.map(bucket => {
          const height = Math.max(
            bucket.value > 0 ? 4 : 0,
            (bucket.value / maxValue) * 100
          );

          return `
            <div
              class="dashboard-chart-column"
              title="${esc(bucket.label)}: ${money(bucket.value)}"
            >
              <div class="dashboard-chart-value">
                ${bucket.value > 0 ? money(bucket.value) : ""}
              </div>

              <div class="dashboard-chart-track">
                <div
                  class="dashboard-chart-bar"
                  style="height: ${height}%"
                ></div>
              </div>

              <small>${esc(bucket.label)}</small>
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  // =====================================================
  // 24. DASHBOARD - PRODUTOS MAIS VENDIDOS
  // =====================================================

  function renderDashboardTopProducts(periodOrders) {
    const container = $("dashTopProducts");

    if (!container) return;

    const ranking = new Map();

    periodOrders.forEach(order => {
      const items = Array.isArray(order.items)
        ? order.items
        : [];

      items.forEach(item => {
        const name = String(item.name || "Produto sem nome");
        const quantity = Number(item.quantity || 0);

        if (!ranking.has(name)) {
          ranking.set(name, {
            name,
            quantity: 0,
            total: 0
          });
        }

        const product = ranking.get(name);

        product.quantity += quantity;

        product.total +=
          Number(item.price || 0) * quantity;
      });
    });

    const topProducts = [...ranking.values()]
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, 5);

    container.innerHTML = topProducts.length
      ? topProducts.map((product, index) => `
          <div class="dashboard-list-item">
            <div>
              <b>${index + 1}. ${esc(product.name)}</b>
              <small>${product.quantity} unidade(s) vendida(s)</small>
            </div>

            <strong>${money(product.total)}</strong>
          </div>
        `).join("")
      : '<p class="muted">Nenhuma venda de produtos neste período.</p>';
  }

  // =====================================================
  // 25. DASHBOARD - PEDIDOS RECENTES
  // =====================================================

  function renderDashboardRecentOrders(periodOrders) {
    const container = $("dashRecentOrders");

    if (!container) return;

    const recent = [...periodOrders]
      .sort((a, b) =>
        new Date(b.created_at) - new Date(a.created_at)
      )
      .slice(0, 5);

    container.innerHTML = recent.length
      ? recent.map(order => `
          <div class="dashboard-list-item">
            <div>
              <b>Pedido #${esc(order.order_number)}</b>

              <small>
                ${esc(order.customer_name || "Cliente não informado")}
                · ${formatDate(order.created_at)}
              </small>
            </div>

            <div>
              <strong>${money(order.total)}</strong>
              <small>${esc(order.status || "Sem status")}</small>
            </div>
          </div>
        `).join("")
      : '<p class="muted">Nenhum pedido neste período.</p>';
  }

  // =====================================================
  // 26. DASHBOARD - PEDIDOS POR STATUS
  // =====================================================

  function renderDashboardStatuses(periodOrders) {
    const container = $("dashStatusList");

    if (!container) return;

    const counts = ORDER_STATUSES.map(status => ({
      status,
      quantity: periodOrders.filter(order =>
        order.status === status
      ).length
    }));

    container.innerHTML = counts.map(item => `
      <div class="dashboard-list-item">
        <span>${esc(item.status)}</span>
        <strong>${item.quantity}</strong>
      </div>
    `).join("");
  }

  // =====================================================
  // 27. DASHBOARD - FILTROS DE PERÍODO
  // =====================================================

  document.querySelectorAll("[data-dashboard-period]")
    .forEach(button => {
      button.addEventListener("click", () => {
        const period = button.dataset.dashboardPeriod;

        if (!["today", "7", "30"].includes(period)) return;

        dashboardPeriod = period;

        document.querySelectorAll("[data-dashboard-period]")
          .forEach(item => {
            item.classList.toggle(
              "active",
              item.dataset.dashboardPeriod === dashboardPeriod
            );
          });

        renderDashboard();
      });
    });

  // =====================================================
  // 28. DASHBOARD - ATUALIZAR
  // =====================================================

  if ($("refreshDashboard")) {
    $("refreshDashboard").addEventListener("click", async () => {
      const button = $("refreshDashboard");

      setButtonLoading(button, true, "ATUALIZANDO...");

      try {
        await loadOrders();

        msg("Dashboard atualizado.");

      } catch (error) {
        console.error("Erro ao atualizar Dashboard:", error);

        msg("Não foi possível atualizar o Dashboard.");

      } finally {
        setButtonLoading(button, false);
      }
    });
  }

  // =====================================================
  // 29. LOGIN
  // =====================================================

  if ($("loginForm")) {
    $("loginForm").addEventListener("submit", async event => {
      event.preventDefault();

      if (!sb) {
        msg("Confira a configuração do Supabase.");
        return;
      }

      const button = $("loginForm").querySelector(
        '[type="submit"]'
      );

      setButtonLoading(button, true, "VERIFICANDO...");

      try {
        const { error } = await sb.auth.signInWithPassword({
          email: $("email").value.trim(),
          password: $("password").value
        });

        if (error) {
          showLoginPanel();

          msg("Erro no login: " + error.message);

          return;
        }

        await show();

      } catch (error) {
        console.error("Erro no login:", error);

        showLoginPanel();

        msg("Não foi possível realizar o login: " + error.message);

      } finally {
        setButtonLoading(button, false);
      }
    });
  }

  // =====================================================
  // 30. LOGOUT
  // =====================================================

  if ($("logout")) {
    $("logout").addEventListener("click", async () => {
      if (!sb) return;

      const button = $("logout");

      setButtonLoading(button, true, "SAINDO...");

      try {
        const { error } = await sb.auth.signOut();

        if (error) {
          throw new Error(error.message);
        }

        products = [];
        coupons = [];
        orders = [];

        showLoginPanel();

      } catch (error) {
        msg("Erro ao sair: " + error.message);

      } finally {
        setButtonLoading(button, false);
      }
    });
  }

  // =====================================================
  // 31. INICIALIZAÇÃO
  // =====================================================

  showLoginPanel();

  session();

  console.log("✅ Delivery Gorde Admin carregado.");

})();
