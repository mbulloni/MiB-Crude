<?php
/** @var \MiB\App $app */
$cfg = $app->config;
$theme = $cfg['theme'];
$u = $app->security->user();
$sidebar = $theme['layout'] !== 'topbar';
// Sidebar: groups are accordions, open only when they hold the current page. Top bar: groups are dropdowns.
$menuHtml = function ($items, $depth = 0) use (&$menuHtml, $sidebar) {
    $out = '';
    foreach ($items as $it) {
        $icon = !empty($it['icon']) ? '<i class="bi bi-' . h($it['icon']) . ' me-2"></i>' : '';
        if ($it['kind'] === 'separator') $out .= '<li><hr class="my-2' . ($sidebar ? '' : ' dropdown-divider') . '"></li>';
        elseif ($it['kind'] === 'header') $out .= '<li class="mc-menu-header' . (!$sidebar && $depth ? ' dropdown-header' : '') . '">' . h($it['label']) . '</li>';
        elseif ($it['kind'] === 'group') {
            $open = !empty($it['active']);
            if ($sidebar) {
                $out .= '<li class="nav-item"><a class="nav-link mc-group' . ($open ? '' : ' collapsed') . '" data-bs-toggle="collapse" aria-expanded="' . ($open ? 'true' : 'false') . '" href="#' . h($it['id']) . '">' . $icon . h($it['label']) . '<i class="bi bi-chevron-down ms-auto small"></i></a>'
                    . '<ul class="nav flex-column collapse' . ($open ? ' show' : '') . ' ms-3" id="' . h($it['id']) . '">' . $menuHtml($it['items'], $depth + 1) . '</ul></li>';
            } elseif ($depth === 0) {
                $out .= '<li class="nav-item dropdown"><a class="nav-link dropdown-toggle' . ($open ? ' active' : '') . '" data-bs-toggle="dropdown" href="#" role="button">' . $icon . h($it['label']) . '</a>'
                    . '<ul class="dropdown-menu" id="' . h($it['id']) . '">' . $menuHtml($it['items'], $depth + 1) . '</ul></li>';
            } else { // a group inside a dropdown: its title, then its entries
                $out .= '<li class="dropdown-header">' . h($it['label']) . '</li>' . $menuHtml($it['items'], $depth + 1);
            }
        } else {
            $out .= '<li class="nav-item"><a class="' . (!$sidebar && $depth ? 'dropdown-item' : 'nav-link') . (!empty($it['active']) ? ' active' : '') . '" href="' . h($it['url']) . '"' . (!empty($it['newWindow']) ? ' target="_blank"' : '') . '>' . $icon . h($it['label']) . '</a></li>';
        }
    }
    return $out;
};
$menu = \MiB\Regions::menu($app, $menuHtml(\MiB\Menu::tree($app)));
?><!doctype html>
<html lang="<?= h($app->lang) ?>"<?= \MiB\Theme::htmlAttrs($app) ?>>
<head>
<meta charset="utf-8">
<?= \MiB\Theme::modeScript() ?>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf-token" content="<?= h($app->csrf()) ?>">
<title><?= h($app->title ? $app->title . ' · ' : '') ?><?= h($app->label($cfg['title'])) ?></title>
<?= \MiB\Theme::css($app) ?>
</head>
<body class="mc-<?= h($theme['density']) ?> <?= $sidebar ? 'mc-sidebar-layout' : 'mc-topbar-layout' ?><?= \MiB\Regions::bodyClass($app) ?>">
<?= \MiB\Regions::html($app, 'header') ?>
<nav class="navbar navbar-expand-lg mc-navbar">
  <div class="container-fluid">
    <?php if ($sidebar): ?><button class="btn btn-link text-white d-lg-none me-2" data-bs-toggle="offcanvas" data-bs-target="#mcSide"><i class="bi bi-list fs-4"></i></button><?php endif ?>
    <a class="navbar-brand" href="<?= h($app->url('home', ['menu' => 1])) ?>"><?php if (is_file($app->root . '/assets/logo.png')): ?><img src="assets/logo.png" alt="" height="28" class="me-2"><?php endif ?><?= h($app->label($cfg['title'])) ?></a>
    <?php if (!$sidebar): ?>
    <button class="navbar-toggler" data-bs-toggle="collapse" data-bs-target="#mcTop"><span class="navbar-toggler-icon"></span></button>
    <div class="collapse navbar-collapse" id="mcTop"><ul class="navbar-nav me-auto mc-topmenu"><?= $menu ?></ul>
    <?php else: ?><div class="ms-auto d-flex align-items-center"><?php endif ?>
      <?php include __DIR__ . '/partials/usermenu.php' ?>
    </div>
  </div>
</nav>
<div class="mc-shell">
  <?php if ($sidebar): ?>
  <aside class="offcanvas-lg offcanvas-start mc-sidebar" id="mcSide" tabindex="-1">
    <div class="offcanvas-body p-0"><ul class="nav flex-column py-2">
      <li class="nav-item"><a class="nav-link<?= $app->page === 'home' ? ' active' : '' ?>" href="<?= h($app->url('home', ['menu' => 1])) ?>"><i class="bi bi-house me-2"></i><?= h(t('menu.home')) ?></a></li>
      <?= $menu ?>
    </ul></div>
  </aside>
  <?php endif ?>
  <main class="mc-main">
    <?php include __DIR__ . '/partials/flash.php' ?>
    <?= $content ?>
  </main>
</div>
<?php if (($mcFooter = \MiB\Regions::html($app, 'footer')) !== ''): ?><footer class="mc-region-footer"><?= $mcFooter ?></footer><?php endif ?>
<?php include __DIR__ . '/partials/modal.php' ?>
<?= \MiB\Theme::js($app, isset($t) ? $t : null, !empty($needCharts), isset($needLibs) ? $needLibs : []) ?>
</body>
</html>
