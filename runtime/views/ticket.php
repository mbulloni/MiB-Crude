<?php /** @var \MiB\App $app */
$stateLabel = function ($s) { $k = 'ticket.st.' . $s; $l = t($k); return $l === $k ? $s : $l; };
$badge = ['open' => 'primary', 'progress' => 'info', 'waiting' => 'warning', 'closed' => 'secondary'];
?>
<?php if ($ticket): ?>
<div class="mb-3"><a href="<?= h($app->url('ticket')) ?>"><i class="bi bi-arrow-left"></i> <?= h(t('ticket.back')) ?></a></div>
<div class="card mb-3"><div class="card-body">
  <div class="d-flex flex-wrap gap-2 align-items-center mb-2">
    <h4 class="m-0">#<?= (int)$ticket['id'] ?> · <?= h($ticket['title']) ?></h4>
    <span class="badge text-bg-<?= h(isset($badge[$ticket['status']]) ? $badge[$ticket['status']] : 'secondary') ?>"><?= h($stateLabel($ticket['status'])) ?></span>
  </div>
  <div class="text-secondary small mb-3"><?= h(t('ticket.opened_on', $ticket['opened_at'])) ?><?php if (!empty($ticket['category_id']) && isset($categories[$ticket['category_id']])): ?> · <?= h($categories[$ticket['category_id']]) ?><?php endif ?></div>
  <div style="white-space: pre-wrap"><?= h($ticket['description']) ?></div>
</div></div>
<h5><?= h(t('ticket.thread')) ?></h5>
<?php foreach ($comments as $c): ?>
<div class="card mb-2"><div class="card-body py-2">
  <div class="small text-secondary"><?= h($c['author']) ?> · <?= h($c['created_at']) ?></div>
  <div style="white-space: pre-wrap"><?= h($c['body']) ?></div>
</div></div>
<?php endforeach ?>
<?php if (!$comments): ?><p class="text-secondary"><?= h(t('ticket.no_answers')) ?></p><?php endif ?>
<?php if ($ticket['status'] !== 'closed'): ?>
<form method="post" class="mt-3"><?= $app->csrfField() ?><input type="hidden" name="ticket" value="<?= (int)$ticket['id'] ?>">
  <textarea class="form-control mb-2" name="body" rows="3" required placeholder="<?= h(t('ticket.add_comment')) ?>"></textarea>
  <button class="btn btn-primary" name="comment" value="1"><i class="bi bi-send"></i> <?= h(t('ticket.send')) ?></button>
</form>
<?php else: ?><p class="text-secondary"><i class="bi bi-lock"></i> <?= h(t('ticket.closed_note')) ?></p><?php endif ?>
<?php else: ?>
<div class="card mb-4"><div class="card-header fw-semibold"><i class="bi bi-life-preserver"></i> <?= h(t('ticket.new')) ?></div>
<form method="post" class="card-body"><?= $app->csrfField() ?>
  <div class="mb-3"><label class="form-label"><?= h(t('ticket.subject')) ?></label><input class="form-control" name="title" maxlength="200" required></div>
  <div class="row g-3 mb-3">
    <?php if ($categories): ?><div class="col-md-6"><label class="form-label"><?= h(t('ticket.category')) ?></label>
      <select class="form-select" name="category_id"><option value="">—</option><?php foreach ($categories as $cid => $cname): ?><option value="<?= (int)$cid ?>"><?= h($cname) ?></option><?php endforeach ?></select></div><?php endif ?>
    <div class="col-md-6"><label class="form-label"><?= h(t('ticket.priority')) ?></label>
      <select class="form-select" name="priority"><?php foreach ($priorities as $p): ?><option value="<?= h($p) ?>"<?= $p === 'normal' ? ' selected' : '' ?>><?= h(t('ticket.pr.' . $p)) ?></option><?php endforeach ?></select></div>
  </div>
  <div class="mb-3"><label class="form-label"><?= h(t('ticket.description')) ?></label><textarea class="form-control" name="description" rows="5"></textarea></div>
  <button class="btn btn-primary" name="open" value="1"><i class="bi bi-send"></i> <?= h(t('ticket.submit')) ?></button>
</form></div>
<h5><?= h(t('ticket.mine')) ?></h5>
<?php if (!$mine): ?><p class="text-secondary"><?= h(t('ticket.none')) ?></p><?php else: ?>
<div class="table-responsive"><table class="table table-hover align-middle">
  <thead><tr><th>#</th><th><?= h(t('ticket.subject')) ?></th><th><?= h(t('ticket.category')) ?></th><th><?= h(t('ticket.status')) ?></th><th><?= h(t('ticket.opened')) ?></th></tr></thead>
  <tbody><?php foreach ($mine as $r): ?>
    <tr><td><?= (int)$r['id'] ?></td><td><a href="<?= h($app->url('ticket', ['id' => $r['id']])) ?>"><?= h($r['title']) ?></a></td>
      <td><?= h(!empty($r['category_id']) && isset($categories[$r['category_id']]) ? $categories[$r['category_id']] : '') ?></td>
      <td><span class="badge text-bg-<?= h(isset($badge[$r['status']]) ? $badge[$r['status']] : 'secondary') ?>"><?= h($stateLabel($r['status'])) ?></span></td>
      <td class="text-nowrap"><?= h($r['opened_at']) ?></td></tr>
  <?php endforeach ?></tbody></table></div>
<?php endif ?>
<?php endif ?>
