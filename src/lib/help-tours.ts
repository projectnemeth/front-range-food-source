// Guided tours behind the footer's "Help me" button. Each step may point at an element
// marked data-tour="…" on the page; a step whose element isn't on screen just shows
// its text. Staff tours are English only; family tours follow the language switcher.
export type Language = "en" | "es" | "ru";
export interface TourStep {
  target?: string;
  title: string;
  body: string;
}
export interface Tour {
  id: string;
  /** The page the tour walks through; opening it elsewhere navigates there first. */
  path: string;
  /** Routes where this tour is the one offered first. */
  matches: (path: string) => boolean;
  adminOnly?: boolean;
  /** Volunteer screens (packing, the iPad). Offered there, and to administrators elsewhere. */
  staff?: boolean;
  title: Partial<Record<Language, string>> & { en: string };
  steps: Partial<Record<Language, TourStep[]>> & { en: TourStep[] };
}

export const tours: Tour[] = [
  {
    id: "packing",
    path: "/packing/manage",
    matches: (p) => p.startsWith("/packing"),
    staff: true,
    title: { en: "Print sheets and follow packing" },
    steps: {
      en: [
        {
          title: "Saturday sheets & packing",
          body: "The coordinator's page for one distribution: bring in the families' orders, print a sheet for each family, then watch packing as it happens. Sign in with your coordinator account if asked.",
        },
        {
          target: "packing-import",
          title: "1. Import the orders",
          body: "Check the pickup date, then choose the form responses file: in the responses spreadsheet, File → Download → Comma-separated values (.csv). Only this date's orders are taken. Importing again later is safe: new and changed orders are added and packing already done is kept.",
        },
        {
          target: "packing-print",
          title: "2. Print the sheets",
          body: "Layout A is for packing on the iPad: the packer scans the sheet's code. Layout B has tick boxes for volunteers who'd rather pack on paper. Both have the family's name, a box count and a marked space for Saturday's arrival label.",
        },
        {
          target: "packing-progress",
          title: "3. Packing progress",
          body: "How many families are packed, who packed them and how many boxes. Needs a look lists boxes finished with items left unticked, orders that changed after packing, and No Show families (they get a pre-packed box, so their order isn't packed; review possible ones in pickup Manage → No Show list). Mark packed on paper records a paper sheet from here if no iPad is handy.",
        },
        {
          title: "Practice pickups",
          body: "A pickup marked PRACTICE (orange notice) holds fictional families for training. Import the practice form responses file for it; real responses are never mixed in.",
        },
      ],
    },
  },
  {
    id: "pack",
    path: "/pack",
    matches: (p) => p.startsWith("/pack") && !p.startsWith("/packing"),
    staff: true,
    title: { en: "Pack a box on the iPad" },
    steps: {
      en: [
        {
          title: "Packing on the iPad",
          body: "Type your name once; it's saved with every family you pack. If someone else picks up the iPad, they press Not you? at the top.",
        },
        {
          target: "pack-code",
          title: "Open a family",
          body: "Pick up the next sheet from the pile. Scan its QR code with the iPad camera, or type the code printed under it, and press Open.",
        },
        {
          title: "NO SHOW",
          body: "If a NO SHOW warning appears above the family's name (it's also printed on their sheet), don't pack the order: the family missed a pickup and gets a pre-packed box on Saturday instead. Ask the coordinator if you think that's wrong.",
        },
        {
          title: "Pack and tick",
          body: "The family's dry goods are listed shelf by shelf. Tick each item as it goes in the box. Read the flags and the family's note at the top (gluten free, vegan, baby needs).",
        },
        {
          title: "Finish",
          body: "Set how many boxes you used with − and +, then press Done. If something isn't ticked, the iPad asks before finishing, so the coordinator sees it under Needs a look. Write the family's name on every box and tape the sheet to the first one.",
        },
        {
          target: "pack-mode",
          title: "Packed on paper?",
          body: "Volunteers who packed with the paper sheet hand it over. Press Record paper sheets, scan the sheet on the finished box, enter the box count, and mark any items left unticked. The iPad stays in this mode until you switch back.",
        },
      ],
    },
  },
  {
    id: "open-ordering",
    path: "/admin/settings",
    matches: (p) => p.startsWith("/admin/settings"),
    adminOnly: true,
    title: { en: "Open ordering for a pickup" },
    steps: {
      en: [
        {
          title: "Ordering settings",
          body: "This page decides when families can order. Distributions are on the 1st and 3rd Saturdays. Each one needs its own pickup batch, and the form only opens for a pickup that has a date.",
        },
        {
          target: "settings-status",
          title: "Is ordering open right now?",
          body: "The top card shows the current pickup and whether ordering is open at this moment, with its ordering window. A red notice means the current pickup can't be used (for example, it has no date). Fix that by creating a new pickup batch below.",
        },
        {
          target: "settings-create",
          title: "Set up the next pickup",
          body: "Do this once per distribution. The pickup date and times are already filled in for the next 1st or 3rd Saturday: ordering opens the Monday after the previous distribution and closes the Tuesday before pickup, at 9:00 AM Denver time. Check them, change anything you need, then press Create pickup batch.",
        },
        {
          target: "settings-create",
          title: "What happens after you press Create",
          body: "If the opening time has already passed, ordering opens right away. If it's in the future, the pickup waits as a scheduled pickup and opens by itself at that time. You can schedule only one future pickup at a time. You can ignore the two UTC offset boxes: they're only for times repeated when daylight saving ends.",
        },
        {
          target: "settings-toggle",
          title: "Open or close by hand",
          body: "Open Manually opens ordering now, whatever the schedule says. Close Manually shuts it now. Use these for an emergency or a last-minute change.",
        },
        {
          target: "settings-schedule",
          title: "Return to Schedule",
          body: "This removes your manual open or close, so ordering again follows the window shown above. If the pickup has no window, following the schedule means ordering stays closed.",
        },
      ],
    },
  },
  {
    id: "dashboard",
    path: "/admin",
    matches: (p) => p === "/admin" || p.startsWith("/admin/print"),
    adminOnly: true,
    title: { en: "See and print orders" },
    steps: {
      en: [
        {
          title: "Admin dashboard",
          body: "Here you see the families' orders for a pickup, print them, and mark boxes packed.",
        },
        {
          target: "dashboard-stats",
          title: "The numbers",
          body: "Registered accounts (everyone with a login, including admins and test accounts: tap it to see who), families who signed up in the last 3 weeks, and how many orders are loaded for the pickup you're viewing.",
        },
        {
          target: "dashboard-batch",
          title: "Choose a pickup",
          body: "Pick which pickup's orders to show. The current pickup is chosen when the page opens. All orders shows every pickup together.",
        },
        {
          target: "dashboard-print",
          title: "Print",
          body: "Print loaded orders prints every order shown. To print only some, tick families in the first column, then press Print selected. If more orders exist, press Load more orders at the bottom first.",
        },
        {
          target: "dashboard-orders",
          title: "Each family",
          body: "Open Details to see what the family asked for. Tick Packed under dry or fresh goods when that box is done; it saves straight away.",
        },
        {
          target: "dashboard-settings",
          title: "Open or close ordering",
          body: 'Settings is where you set up the next pickup and open or close the order form. Choose "Open ordering for a pickup" in Help for a walk-through.',
        },
      ],
    },
  },
  {
    id: "request",
    path: "/request",
    matches: (p) => p.startsWith("/request"),
    title: {
      en: "Request food",
      es: "Pedir comida",
      ru: "Заказать продукты",
    },
    steps: {
      en: [
        {
          title: "Request food",
          body: "Food is picked up on the 1st and 3rd Saturdays of the month. The form opens the Monday after a distribution and closes the Tuesday before the next one. If it says Form Closed, come back when it opens.",
        },
        {
          title: "Step 1",
          body: "Confirm you can pick up on the date shown, then check your family's details.",
        },
        {
          title: "Step 2",
          body: "Tick the items your family needs and press Submit Request. You can send one request for each pickup.",
        },
        {
          target: "language",
          title: "Language",
          body: "Use these buttons to switch between English, Spanish and Russian at any time.",
        },
      ],
      es: [
        {
          title: "Pedir comida",
          body: "La comida se recoge el 1.º y el 3.er sábado de cada mes. El formulario abre el lunes después de una distribución y cierra el martes antes de la siguiente. Si dice Formulario Cerrado, vuelva cuando abra.",
        },
        {
          title: "Paso 1",
          body: "Confirme que puede recoger en la fecha indicada y revise los datos de su familia.",
        },
        {
          title: "Paso 2",
          body: "Marque lo que su familia necesita y presione Enviar. Puede enviar un pedido por cada recogida.",
        },
        {
          target: "language",
          title: "Idioma",
          body: "Use estos botones para cambiar entre inglés, español y ruso en cualquier momento.",
        },
      ],
      ru: [
        {
          title: "Заказать продукты",
          body: "Продукты выдаются в 1-ю и 3-ю субботу месяца. Форма открывается в понедельник после раздачи и закрывается во вторник перед следующей. Если форма закрыта, вернитесь, когда она откроется.",
        },
        {
          title: "Шаг 1",
          body: "Подтвердите, что сможете забрать продукты в указанный день, и проверьте данные семьи.",
        },
        {
          title: "Шаг 2",
          body: "Отметьте, что нужно вашей семье, и нажмите «Отправить». На каждую выдачу можно отправить одну заявку.",
        },
        {
          target: "language",
          title: "Язык",
          body: "Этими кнопками можно в любой момент переключить язык: английский, испанский или русский.",
        },
      ],
    },
  },
  {
    id: "start",
    path: "/",
    matches: () => true,
    title: {
      en: "Getting started",
      es: "Cómo empezar",
      ru: "С чего начать",
    },
    steps: {
      en: [
        {
          title: "Welcome",
          body: "Front Range Food Source gives food boxes to families. Pickup is on the 1st and 3rd Saturdays of the month, 9–11 AM, at The Rock Church, 4881 Cherokee Dr, Castle Rock.",
        },
        {
          title: "1. Create your family account",
          body: "Press Register and fill in your family's details once. Next time, just log in. Forgot your password? Use Forgot Password on the login page.",
        },
        {
          title: "2. Request food",
          body: "After logging in, press Food Request Form while ordering is open (from the Monday after a distribution until the Tuesday before the next one).",
        },
        {
          target: "language",
          title: "Language",
          body: "Use these buttons to switch between English, Spanish and Russian at any time.",
        },
      ],
      es: [
        {
          title: "Bienvenido",
          body: "Front Range Food Source entrega cajas de comida a familias. La recogida es el 1.º y el 3.er sábado de cada mes, de 9 a 11 AM, en The Rock Church, 4881 Cherokee Dr, Castle Rock.",
        },
        {
          title: "1. Cree la cuenta de su familia",
          body: "Presione Registrarse y complete los datos de su familia una sola vez. La próxima vez, solo inicie sesión. ¿Olvidó su contraseña? Use la opción en la página de inicio de sesión.",
        },
        {
          title: "2. Pida comida",
          body: "Después de iniciar sesión, abra el formulario de pedido mientras esté abierto (desde el lunes después de una distribución hasta el martes antes de la siguiente).",
        },
        {
          target: "language",
          title: "Idioma",
          body: "Use estos botones para cambiar entre inglés, español y ruso en cualquier momento.",
        },
      ],
      ru: [
        {
          title: "Добро пожаловать",
          body: "Front Range Food Source выдаёт семьям наборы продуктов. Выдача — в 1-ю и 3-ю субботу месяца, с 9 до 11 утра, в The Rock Church, 4881 Cherokee Dr, Castle Rock.",
        },
        {
          title: "1. Создайте учётную запись семьи",
          body: "Нажмите «Регистрация» и один раз заполните данные семьи. В следующий раз просто войдите. Забыли пароль? Воспользуйтесь ссылкой на странице входа.",
        },
        {
          title: "2. Закажите продукты",
          body: "После входа откройте форму заявки, пока приём открыт (с понедельника после раздачи до вторника перед следующей).",
        },
        {
          target: "language",
          title: "Язык",
          body: "Этими кнопками можно в любой момент переключить язык: английский, испанский или русский.",
        },
      ],
    },
  },
];

/** Tours this visitor may take, the one for the current page first. */
export function toursFor(path: string, admin: boolean): Tour[] {
  const staffPage = /^\/pack(ing)?(\/|$)/.test(path);
  const available = tours.filter((tour) =>
    staffPage
      ? tour.staff
      : (admin || !tour.adminOnly) && (admin || !tour.staff),
  );
  const first = available.find((tour) => tour.matches(path));
  return first ? [first, ...available.filter((t) => t !== first)] : available;
}
