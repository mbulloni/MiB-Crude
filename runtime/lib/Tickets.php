<?php
namespace MiB;

/**
 * Ticket page for ordinary users, apart from the generated management of the tickets (tables, kanban, comments):
 * the user opens a ticket (title, category, priority, description), follows his own tickets and answers in their
 * thread. It writes straight into the tables named in settings.tickets (the "helpdesk" template: tickets with
 * title, category_id, priority, status, requester, assigned_to, opened_at, description; comments with ticket_id,
 * author, created_at, body; categories with id, name), so the user needs no right on them: status, assignment and the
 * rest stay with the administrators, who work on the generated screens.
 */
class Tickets
{
    const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

    private $app;
    private $db;
    private $cfg;

    public static function enabled(App $app)
    {
        $c = $app->setting('tickets', []);
        return !empty($c['enabled']) && !empty($c['table']);
    }

    public function __construct(App $app)
    {
        $this->app = $app;
        $this->db = $app->db();
        $this->cfg = array_merge(['comments' => '', 'categories' => ''], (array)$app->setting('tickets', []));
    }

    private function me()
    {
        $u = $this->app->security->user();
        return $u ? (string)$u['username'] : '';
    }

    private function lower(array $rows)
    {
        return array_map(function ($r) { return array_change_key_case($r, CASE_LOWER); }, $rows);
    }

    private function ticket($id)
    {
        $db = $this->db;
        $row = $db->row('SELECT * FROM ' . $db->table($this->cfg['table']) . ' WHERE ' . $db->q('id') . ' = ? AND ' . $db->q('requester') . ' = ?', [$id, $this->me()]);
        return $row ? array_change_key_case($row, CASE_LOWER) : null;
    }

    public function run()
    {
        $db = $this->db;
        $me = $this->me();
        $id = isset($_GET['id']) ? (int)$_GET['id'] : 0;
        if ($_SERVER['REQUEST_METHOD'] === 'POST') {
            if (isset($_POST['open'])) $this->open($me);
            elseif (isset($_POST['comment'])) $this->comment($me, (int)(isset($_POST['ticket']) ? $_POST['ticket'] : 0));
            redirect($this->app->url('ticket'));
        }
        $categories = [];
        if ($this->cfg['categories'] !== '') {
            foreach ($this->lower($db->all('SELECT * FROM ' . $db->table($this->cfg['categories']) . ' ORDER BY ' . $db->q('name'))) as $c) $categories[$c['id']] = $c['name'];
        }
        $ticket = $id ? $this->ticket($id) : null;
        if ($id && !$ticket) throw new HttpError(t('error.notfound'), 404);
        $comments = [];
        if ($ticket && $this->cfg['comments'] !== '') {
            $comments = $this->lower($db->all('SELECT * FROM ' . $db->table($this->cfg['comments']) . ' WHERE ' . $db->q('ticket_id') . ' = ? ORDER BY ' . $db->q('created_at') . ', ' . $db->q('id'), [$ticket['id']]));
        }
        $mine = $ticket ? [] : $this->lower($db->all('SELECT * FROM ' . $db->table($this->cfg['table']) . ' WHERE ' . $db->q('requester') . ' = ? ORDER BY ' . $db->q('opened_at') . ' DESC, ' . $db->q('id') . ' DESC', [$me]));
        $this->app->title = t('ticket.title');
        $this->app->render('ticket', ['categories' => $categories, 'ticket' => $ticket, 'comments' => $comments, 'mine' => $mine, 'priorities' => self::PRIORITIES]);
    }

    private function open($me)
    {
        $title = trim(isset($_POST['title']) ? (string)$_POST['title'] : '');
        if ($title === '') { $this->app->flash('danger', t('val.required', t('ticket.subject'))); return; }
        $priority = isset($_POST['priority']) && in_array($_POST['priority'], self::PRIORITIES, true) ? $_POST['priority'] : 'normal';
        $values = [
            'title' => mb_substr($title, 0, 200),
            'priority' => $priority,
            'status' => 'open',
            'requester' => $me,
            'opened_at' => date('Y-m-d H:i:s'),
            'description' => trim(isset($_POST['description']) ? (string)$_POST['description'] : ''),
        ];
        $cat = isset($_POST['category_id']) ? (int)$_POST['category_id'] : 0;
        if ($cat && $this->cfg['categories'] !== '') $values['category_id'] = $cat;
        $this->db->insert($this->cfg['table'], $values);
        $this->app->flash('success', t('ticket.sent'));
    }

    private function comment($me, $ticketId)
    {
        $t = $this->ticket($ticketId);
        $body = trim(isset($_POST['body']) ? (string)$_POST['body'] : '');
        if (!$t || $body === '' || $this->cfg['comments'] === '') return;
        $this->db->insert($this->cfg['comments'], ['ticket_id' => $t['id'], 'author' => $me, 'created_at' => date('Y-m-d H:i:s'), 'body' => $body]);
        $this->app->flash('success', t('ticket.answered'));
        redirect($this->app->url('ticket', ['id' => $t['id']]));
    }
}
