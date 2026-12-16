<?php
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { exit(0); }

$TESTS_FILE = __DIR__ . '/datas.json';
$RESULTS_FILE = __DIR__ . '/savee.json';
$SETTINGS_FILE = __DIR__ . '/settings.json';

function readJSON($file, $default = []) {
    if (!file_exists($file)) return $default;
    $data = json_decode(file_get_contents($file), true);
    return $data !== null ? $data : $default;
}

function writeJSON($file, $data) {
    file_put_contents($file, json_encode($data, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
}

$action = $_GET['action'] ?? '';

switch ($action) {

    case 'getTests':
        echo json_encode(readJSON($TESTS_FILE, []), JSON_UNESCAPED_UNICODE);
        break;

    case 'saveTests':
        $input = json_decode(file_get_contents('php://input'), true);
        if (!$input || !isset($input['questions'])) {
            echo json_encode(['error' => 'No questions provided']);
            break;
        }
        $mode = $input['mode'] ?? 'append'; // append or replace
        if ($mode === 'append') {
            $existing = readJSON($TESTS_FILE, []);
            $all = array_merge($existing, $input['questions']);
        } else {
            $all = $input['questions'];
        }
        writeJSON($TESTS_FILE, $all);
        echo json_encode(['success' => true, 'total' => count($all)], JSON_UNESCAPED_UNICODE);
        break;

    case 'clearTests':
        writeJSON($TESTS_FILE, []);
        echo json_encode(['success' => true]);
        break;

    case 'getResults':
        echo json_encode(readJSON($RESULTS_FILE, []), JSON_UNESCAPED_UNICODE);
        break;

    case 'saveResult':
        $input = json_decode(file_get_contents('php://input'), true);
        if (!$input) {
            echo json_encode(['error' => 'No data']);
            break;
        }
        $results = readJSON($RESULTS_FILE, []);
        $results[] = $input;
        writeJSON($RESULTS_FILE, $results);
        echo json_encode(['success' => true, 'total' => count($results)], JSON_UNESCAPED_UNICODE);
        break;

    case 'clearResults':
        writeJSON($RESULTS_FILE, []);
        echo json_encode(['success' => true]);
        break;

    case 'getSettings':
        $defaults = [
            'randomQuestions' => false,
            'randomVariants' => false,
            'timerSeconds' => 60,
            'showMemorize' => false
        ];
        echo json_encode(readJSON($SETTINGS_FILE, $defaults), JSON_UNESCAPED_UNICODE);
        break;

    case 'saveSettings':
        $input = json_decode(file_get_contents('php://input'), true);
        if ($input) {
            writeJSON($SETTINGS_FILE, $input);
            echo json_encode(['success' => true]);
        } else {
            echo json_encode(['error' => 'No data']);
        }
        break;

    default:
        echo json_encode(['error' => 'Unknown action', 'actions' => [
            'getTests', 'saveTests', 'clearTests',
            'getResults', 'saveResult', 'clearResults',
            'getSettings', 'saveSettings'
        ]]);
}
?>
