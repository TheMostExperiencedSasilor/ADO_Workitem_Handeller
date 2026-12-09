import sys
from pathlib import Path
from unittest.mock import Mock

import pytest
import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app import create_app
from config import AppConfig
from routes.test_plan_routes import parse_test_plan_url
from services.ado_client import AdoClient
from services.ado_session import clear_ado_session, set_ado_session
from services.ado_session import ado_session_generation

URL = "https://dev.azure.com/aspentechnology/AspenTech%20SAFe/_testPlans/execute?planId=83602&suiteId=106867"
GUID = "62a9f1bd-6a09-6642-93a0-01d15fd46498"


@pytest.fixture
def config(monkeypatch):
    # Keep the existing HTTP mocks usable through the assignment's pooled session.
    monkeypatch.setattr(requests.Session, 'get', lambda self, *args, **kwargs: requests.get(*args, **kwargs))
    monkeypatch.setattr(requests.Session, 'patch', lambda self, *args, **kwargs: requests.patch(*args, **kwargs))
    for name, value in {"ADO_ORGANIZATION": "configured-org", "ADO_PROJECT": "configured project", "ADO_PAT": "unit-test-secret"}.items():
        monkeypatch.setenv(name, value)
    value = AppConfig.from_env()
    set_ado_session(
        value.ado_organization,
        value.ado_project,
        value.ado_pat,
        value.ado_api_version,
    )
    yield value
    clear_ado_session()


@pytest.mark.parametrize('url', [
    URL,
    URL.replace('/_testPlans/execute?', '/_testPlans/define?'),
    URL.replace('/_testPlans/execute?', '/_testPlans/charts?'),
    URL.replace('planId=83602&suiteId=106867', 'suiteId=106867&extra=x&planId=83602'),
])
def test_valid_url(url):
    assert parse_test_plan_url(url) == (83602, 106867)


@pytest.mark.parametrize('query, message', [
    ('suiteId=2', 'planId is missing'), ('planId=1', 'suiteId is missing'),
    ('planId=&suiteId=2', 'planId is missing'),
    ('planId=abc&suiteId=2', 'planId must'), ('planId=1&suiteId=2.5', 'suiteId must'),
    ('planId=-1&suiteId=2', 'planId must'), ('planId=0&suiteId=2', 'planId must'),
    ('planId=2147483648&suiteId=2', 'planId must'),
    ('planId=1&planId=2&suiteId=3', 'planId must'),
])
def test_invalid_ids(query, message):
    with pytest.raises(ValueError, match=message):
        parse_test_plan_url(URL.split('?')[0] + '?' + query)


@pytest.mark.parametrize('url', [None, '', 'not a URL', 'javascript:alert(1)', 'https://[invalid', 'https://host:bad/_testPlans/execute', 'https://host/other?planId=1&suiteId=2'])
def test_invalid_urls(url):
    with pytest.raises(ValueError, match='Invalid URL'):
        parse_test_plan_url(url)


@pytest.mark.parametrize('url', [
    URL,
    URL.replace('/_testPlans/execute?', '/_testPlans/define?'),
    URL.replace('/_testPlans/execute?', '/_testPlans/charts?'),
])
def test_summary_and_empty_suite(config, monkeypatch, url):
    client = create_app().test_client()
    monkeypatch.setattr(AdoClient, 'read_test_suite_name', Mock(return_value='V15.2_HYSYS_New Features'))
    monkeypatch.setattr(AdoClient, 'read_test_plan_name', Mock(return_value='Release Plan'))
    for points, summary in [
        ([{'outcome': outcome} for outcome in ['Passed', 'Failed', 'Blocked', 'Not Run', 'Unspecified']],
         {'total': 5, 'passed': 1, 'failed': 1, 'other': 3}),
        ([], {'total': 0, 'passed': 0, 'failed': 0, 'other': 0}),
    ]:
        read = Mock(return_value=points)
        monkeypatch.setattr(AdoClient, 'read_test_points', read)
        response = client.post('/api/test-plans/read-suite', json={'url': url})
        assert response.status_code == 200
        assert response.json['summary'] == summary
        assert response.json['testPoints'] == points
        assert response.json['planId'] == 83602
        assert response.json['planName'] == 'Release Plan'
        assert response.json['suiteName'] == 'V15.2_HYSYS_New Features'
        read.assert_called_once_with(83602, 106867)
        if not points:
            assert 'no test points' in response.json['message']


def test_assignment_preview_includes_plan_and_suite_names(config, monkeypatch):
    client = Mock()
    client.read_test_plan_name.return_value = 'Release Plan'
    client.read_test_suite_name.return_value = 'Regression'
    service = Mock()
    service.build_assignment_rows.return_value = {
        'rows': [], 'assignedCount': 0, 'matchedTester': '',
    }
    monkeypatch.setattr('routes.test_assignment_workbook_routes._client', lambda: client)
    monkeypatch.setattr('routes.test_assignment_workbook_routes._service', lambda: service)
    response = create_app().test_client().post('/api/test-plans/assignment-preview',
                                              json={'url': URL, 'tester': 'Tester'})
    assert response.status_code == 200
    assert response.json['planName'] == 'Release Plan'
    assert response.json['suiteName'] == 'Regression'
    client.read_test_plan_name.assert_called_once_with(83602)
    client.read_test_suite_name.assert_called_once_with(83602, 106867)


@pytest.mark.parametrize('name', [' Release Plan ', '', None])
def test_read_test_plan_name_validates_response(config, monkeypatch, name):
    response = Mock(status_code=200, json=Mock(return_value={'name': name}))
    get = Mock(return_value=response)
    monkeypatch.setattr('services.ado_client.requests.get', get)
    client = AdoClient(config)
    if name:
        assert client.read_test_plan_name(83602) == 'Release Plan'
    else:
        with pytest.raises(ValueError, match='Invalid Azure DevOps test plan response'):
            client.read_test_plan_name(83602)
    assert get.call_args.args[0].endswith('/_apis/testplan/Plans/83602')


def test_missing_configuration():
    clear_ado_session()
    response = create_app().test_client().post('/api/test-plans/read-suite', json={'url': URL})
    assert response.status_code == 400
    assert 'not connected' in response.json['error'].lower()


@pytest.mark.parametrize('status, text', [(401, 'authentication'), (403, 'authentication'), (404, 'not found'), (500, 'REST API')])
def test_http_errors_are_redacted(config, monkeypatch, status, text):
    response = requests.Response()
    response.status_code = status
    error = requests.HTTPError('unit-test-secret upstream details', response=response)
    monkeypatch.setattr(AdoClient, 'read_test_points', Mock(side_effect=error))
    result = create_app().test_client().post('/api/test-plans/read-suite', json={'url': URL})
    assert result.status_code == (status if status != 500 else 502)
    assert text in result.json['error']
    assert 'unit-test-secret' not in result.text


@pytest.mark.parametrize('error, status', [(requests.Timeout('unit-test-secret'), 504), (requests.ConnectionError('unit-test-secret'), 502), (ValueError('unit-test-secret'), 502)])
def test_other_errors_are_redacted(config, monkeypatch, error, status):
    monkeypatch.setattr(AdoClient, 'read_test_points', Mock(side_effect=error))
    result = create_app().test_client().post('/api/test-plans/read-suite', json={'url': URL})
    assert result.status_code == status
    assert 'unit-test-secret' not in result.text


def page(items, token=None):
    return Mock(status_code=200, headers={'x-ms-continuationtoken': token} if token else {}, json=Mock(return_value={'value': items}))


def point(case_id, name='', outcome='passed'):
    return {'id': 5000 + case_id, 'testCaseReference': {'id': case_id, 'name': name}, 'results': {'outcome': outcome}}


def test_pagination_order_titles_and_config(config, monkeypatch):
    get = Mock(side_effect=[
        page([point(1), point(2, 'Two', 'failed')], 'points-next'),
        page([point(1), point(3, 'Three', 'notExecuted')]),
        page([{'workItem': {'id': 1}, 'order': 23}], 'cases-next'),
        page([{'workItem': {'id': 2}, 'order': 21}, {'workItem': {'id': 3}}]),
    ])
    monkeypatch.setattr('services.ado_client.requests.get', get)
    client = AdoClient(config)
    client.read_work_items = Mock(return_value=[{'id': 1, 'fields': {'System.Title': 'One | Full title'}}])
    rows = client.read_test_points(83602, 106867)
    assert [row['testCaseId'] for row in rows] == [2, 1, 1, 3]
    assert [row['order'] for row in rows] == [21, 23, 23, None]
    assert rows[1]['title'] == 'One | Full title'
    assert rows[0]['outcome'] == 'Failed'
    assert rows[-1]['outcome'] == 'Not Run'
    client.read_work_items.assert_called_once_with([1])
    calls = get.call_args_list
    assert calls[1].kwargs['params']['continuationToken'] == 'points-next'
    assert calls[3].kwargs['params']['continuationToken'] == 'cases-next'
    assert 'continuationToken' not in calls[0].kwargs['params']
    assert 'configured-org/configured%20project/' in calls[0].args[0]
    assert all(call.kwargs['headers'] == client.headers for call in calls)
    assert set(rows[0]) == {
        'testCaseId', 'testPointId', 'title', 'outcome', 'outcomeKnown', 'tester', 'testerId',
        'testerKnown', 'testerEmail', 'configurationId', 'configuration', 'configurationKnown', 'order',
    }


def test_missing_orders_preserve_api_order(config, monkeypatch):
    client = AdoClient(config)
    monkeypatch.setattr(client, '_read_test_plan_pages', Mock(side_effect=[
        [point(9, 'Nine'), point(2, 'Two')], []]))
    rows = client.read_test_points(1, 2)
    assert [row['testCaseId'] for row in rows] == [9, 2]
    assert all(row['order'] is None for row in rows)


def test_title_batches_and_empty_points(config, monkeypatch):
    client = AdoClient(config)
    monkeypatch.setattr(client, '_read_test_plan_pages', Mock(side_effect=[
        [point(i) for i in range(1, 202)], []]))
    client.read_work_items = Mock(return_value=[])
    assert len(client.read_test_points(1, 2)) == 201
    assert [len(call.args[0]) for call in client.read_work_items.call_args_list] == [200, 1]
    pages = Mock(return_value=[])
    monkeypatch.setattr(client, '_read_test_plan_pages', pages)
    assert client.read_test_points(1, 2) == []
    pages.assert_called_once()


def test_repeated_continuation_rejected(config, monkeypatch):
    monkeypatch.setattr('services.ado_client.requests.get', Mock(return_value=page([], 'same')))
    with pytest.raises(ValueError, match='Repeated'):
        AdoClient(config).read_test_points(1, 2)


def test_existing_work_item_reader(config, monkeypatch):
    get = Mock(return_value=page([{'id': 123, 'fields': {'System.Title': 'Existing work item'}}]))
    monkeypatch.setattr('services.ado_client.requests.get', get)
    response = create_app().test_client().post('/api/work-items/read', json={'ids': [123]})
    assert response.status_code == 200
    assert response.json['workItems'][0]['id'] == 123
    assert get.call_args.args[0].endswith('/_apis/wit/workitems')
    assert get.call_args.kwargs['params']['ids'] == '123'


def test_summary_section_is_served_and_endpoint_registered():
    app = create_app()
    client = app.test_client()
    response = client.get("/")
    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert '<h2 id="testPlanHeading">Test Result Summary</h2>' in html
    assert 'id="testResultsSummaryTab"' in html
    assert 'id="testResultsTrackerTab"' in html
    assert 'id="testResultsChartsTab"' in html
    assert 'id="testResultsSummaryPanel"' in html
    assert 'id="testResultsTrackerPanel"' in html
    assert 'id="testResultsChartsPanel"' in html
    assert html.index('id="connectAdoButton"') < html.index('id="testResultsSummaryTab"') < html.index('id="testPlanHeading"') < html.index('class="panel work-type-panel"')
    for element_id in ("testPlanUrl", "loadTestSuiteButton", "testSuiteSummary", "testSuiteRows",
                       "copyTestSuiteButton", "copyFailedTestsButton"):
        assert f'id="{element_id}"' in html
    assert any(rule.rule == "/api/test-plans/read-suite" and "POST" in rule.methods
               for rule in app.url_map.iter_rules())


@pytest.mark.parametrize('project, encoded', [
    ('AspenTech SAFe', 'AspenTech%20SAFe'),
    ('AspenTech%20SAFe', 'AspenTech%20SAFe'),
    ('Project + QA', 'Project%20%2B%20QA'),
    ('Project%20%2B%20QA', 'Project%20%2B%20QA'),
    ('Project  QA', 'Project%20%20QA'),
    ('测试 项目', '%E6%B5%8B%E8%AF%95%20%E9%A1%B9%E7%9B%AE'),
    ('100% Ready', '100%25%20Ready'),
])
def test_project_path_encoded_once_for_all_readers(config, monkeypatch, project, encoded):
    from dataclasses import replace
    client = AdoClient(replace(config, ado_project=project))
    project_response = Mock(status_code=200, headers={'Content-Type': 'application/json'},
                            json=Mock(return_value={'id': 'project-id', 'name': project}))
    suite_response = Mock(status_code=200, json=Mock(return_value={'name': 'Suite name'}))
    get = Mock(side_effect=[project_response, page([]), page([]), suite_response])
    monkeypatch.setattr('services.ado_client.requests.get', get)
    client.test_connection()
    client.read_work_items([123])
    client.read_test_points(83602, 106867)
    assert client.read_test_suite_name(83602, 106867) == 'Suite name'
    urls = [call.args[0] for call in get.call_args_list]
    assert urls == [
        f'https://dev.azure.com/configured-org/_apis/projects/{encoded}',
        f'https://dev.azure.com/configured-org/{encoded}/_apis/wit/workitems',
        f'https://dev.azure.com/configured-org/{encoded}/_apis/testplan/Plans/83602/Suites/106867/TestPoint',
        f'https://dev.azure.com/configured-org/{encoded}/_apis/testplan/Plans/83602/Suites/106867',
    ]


@pytest.mark.parametrize('identity, expected', [
    ({'displayName': 'Jane | QA', 'uniqueName': 'jane@example.test'}, 'Jane | QA'),
    ({'uniqueName': 'jane@example.test'}, 'jane@example.test'),
    ({}, ''), (None, ''), ('Jane', 'Jane'),
])
def test_tester_is_assigned_point_identity(config, monkeypatch, identity, expected):
    client = AdoClient(config)
    raw = point(1, 'Case')
    raw['tester'] = identity
    raw['results']['lastResultDetails'] = {'runBy': {'displayName': 'Someone else'}}
    monkeypatch.setattr(client, '_read_test_plan_pages', Mock(side_effect=[[raw], []]))
    assert client.read_test_points(1, 2)[0]['tester'] == expected


def test_verify_tester_identity_exact_case_insensitive(config, monkeypatch):
    response = Mock(status_code=200)
    response.raise_for_status = Mock()
    response.json = Mock(return_value={'value': [{
        'originId': 'identity-guid',
        'descriptor': 'aad.identity-guid',
        'displayName': 'Jane Tester',
        'mailAddress': 'Jane.Example@Example.test',
        'subjectKind': 'user',
    }]})
    storage = Mock(status_code=200, json=Mock(return_value={'value': GUID}))
    get = Mock(side_effect=[response, storage])
    monkeypatch.setattr('services.ado_client.requests.get', get)
    identity = AdoClient(config).verify_tester_identity(' jane.example@example.test ')
    assert identity == {
        'id': GUID,
        'displayName': 'Jane Tester',
        'email': 'Jane.Example@Example.test',
        'descriptor': 'aad.identity-guid',
    }
    assert get.call_args.args[0].endswith('/graph/storagekeys/aad.identity-guid')


def test_assign_tester_updates_only_selected_test_points(config, monkeypatch):
    client = AdoClient(config)
    patch = Mock(return_value=Mock(status_code=200, json=Mock(return_value=[{'id': 5001}])))
    patch.return_value.raise_for_status = Mock()
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    client.assign_test_points_tester(83602, 106867, [5001], GUID)
    assert patch.call_args.args[0].endswith('/TestPoint')
    assert patch.call_args.kwargs['json'] == [{'id': 5001, 'tester': {'id': GUID}}]


def test_bulk_assign_204_uses_one_patch(config, monkeypatch):
    client = AdoClient(config)
    point_ids = list(range(6001, 6205))
    patch = Mock(return_value=Mock(
        status_code=200,
        json=Mock(return_value=[
            {'id': point_id, 'tester': {'id': GUID}}
            for point_id in point_ids
        ]),
    ))
    patch.return_value.raise_for_status = Mock()
    monkeypatch.setattr('services.ado_client.requests.patch', patch)

    result = client.assign_test_points_tester(218969, 218977, point_ids, GUID)

    assert len(patch.call_args_list) == 1
    assert patch.call_args.args[0].endswith('/TestPoint')
    assert len(patch.call_args.kwargs['json']) == 204
    assert result['requestedIds'] == point_ids
    assert len(result['value']) == 204


def test_bulk_assign_deduplicates_point_ids(config, monkeypatch):
    client = AdoClient(config)
    patch = Mock(return_value=Mock(
        status_code=200,
        json=Mock(return_value=[
            {'id': 6001, 'tester': {'id': GUID}},
        ]),
    ))
    patch.return_value.raise_for_status = Mock()
    monkeypatch.setattr('services.ado_client.requests.patch', patch)

    client.assign_test_points_tester(
        218969, 218977, [6001, 6001, 6002], GUID,
    )

    assert patch.call_args.kwargs['json'] == [
        {'id': 6001, 'tester': {'id': GUID}},
        {'id': 6002, 'tester': {'id': GUID}},
    ]


def test_assign_route_204_points_uses_one_bulk_update_and_no_relookup(config, monkeypatch):
    client_post = create_app().test_client()
    verify = Mock(return_value={
        'id': GUID,
        'displayName': 'Jane Tester',
        'email': 'jane@example.test',
        'descriptor': 'aad.identity-guid',
    })
    monkeypatch.setattr(AdoClient, 'verify_tester_identity', verify)
    verify_response = client_post.post(
        '/api/test-plans/verify-tester',
        json={'email': 'jane@example.test'},
    )
    assert verify_response.status_code == 200

    point_ids = list(range(6001, 6205))
    from routes.test_plan_routes import _suite_mappings
    _suite_mappings[(ado_session_generation(), 218969, 218977)] = {
        point_id: (1000 + index, 'None') for index, point_id in enumerate(point_ids)
    }
    bulk = Mock(return_value={
        'value': [
            {'id': point_id, 'tester': {'id': GUID}}
            for point_id in point_ids
        ],
        'requestedIds': point_ids,
    })
    suite_read = Mock(side_effect=AssertionError('suite read must not occur'))
    monkeypatch.setattr(AdoClient, 'assign_test_points_tester', bulk)
    monkeypatch.setattr(AdoClient, 'read_test_points', suite_read)
    reconcile = Mock(return_value=[
        {'testPointId': point_id, 'testCaseId': 1000 + index, 'configurationId': None,
         'testerId': GUID, 'tester': 'Server name', 'testerKnown': True}
        for index, point_id in enumerate(point_ids)
    ])
    monkeypatch.setattr(AdoClient, 'verify_bulk_test_point_assignment', reconcile)

    response = client_post.post('/api/test-plans/assign-tester', json={
        'planId': 218969,
        'suiteId': 218977,
        'email': 'jane@example.test',
        'identityId': GUID,
        'sessionGeneration': ado_session_generation(),
        'targets': [
            {'testPointId': point_id, 'testCaseId': 1000 + index}
            for index, point_id in enumerate(point_ids)
        ],
    })

    assert response.status_code == 200
    assert len(bulk.call_args_list) == 1
    assert len(bulk.call_args.args[2]) == 204
    assert bulk.call_args.args[3] == GUID
    assert response.json['counts']['targeted'] == 204
    assert response.json['counts']['assigned'] == 204
    assert response.json['counts']['alreadyAssigned'] == 0
    verify.assert_called_once_with('jane@example.test')
    suite_read.assert_not_called()
    reconcile.assert_called_once()


def test_assign_route_does_not_skip_stale_planner_assignments(config, monkeypatch):
    client_post = create_app().test_client()
    monkeypatch.setattr(AdoClient, 'verify_tester_identity', Mock(return_value={
        'id': GUID,
        'displayName': 'Jane Tester',
        'email': 'jane@example.test',
        'descriptor': 'aad.identity-guid',
    }))
    assert client_post.post(
        '/api/test-plans/verify-tester',
        json={'email': 'jane@example.test'},
    ).status_code == 200
    from routes.test_plan_routes import _suite_mappings
    _suite_mappings[(ado_session_generation(), 218969, 218977)] = {6001: (1001, 'None')}
    bulk = Mock(return_value={'value': [], 'httpStatus': 200})
    monkeypatch.setattr(AdoClient, 'assign_test_points_tester', bulk)
    reconcile = Mock(return_value=[
        {'testPointId': 6001, 'testCaseId': 1001, 'configurationId': None,
         'testerId': None, 'tester': '', 'testerKnown': True},
    ])
    monkeypatch.setattr(AdoClient, 'verify_bulk_test_point_assignment', reconcile)

    response = client_post.post('/api/test-plans/assign-tester', json={
        'planId': 218969,
        'suiteId': 218977,
        'email': 'jane@example.test',
        'identityId': GUID,
        'sessionGeneration': ado_session_generation(),
        'targets': [
            {'testPointId': 6001, 'testCaseId': 1001, 'currentTesterId': GUID},
            {'testPointId': 6001, 'testCaseId': 1001, 'currentTesterId': GUID},
        ],
    })

    assert response.status_code == 207
    assert response.json['counts']['targeted'] == 1
    assert response.json['counts']['alreadyAssigned'] == 0
    assert response.json['counts']['assigned'] == 0
    assert response.json['counts']['failed'] == 1
    assert response.json['counts']['unverified'] == 0
    assert response.json['diagnostics']['patchRequests'] == 1
    assert response.json['testPoints'][0]['tester'] == ''
    bulk.assert_called_once()


def assignment_request(monkeypatch, size=1, current_id=None):
    from routes.test_plan_routes import _suite_mappings, _verified_testers
    generation = ado_session_generation()
    _verified_testers[(generation, 'tester@example.test')] = {
        'id': GUID, 'email': 'tester@example.test', 'displayName': 'Intended name',
    }
    targets = [
        {'testPointId': 9000 + index, 'testCaseId': 24155,
         'configurationId': index + 1, 'currentTesterId': current_id}
        for index in range(size)
    ]
    _suite_mappings[(generation, 218969, 218977)] = {
        item['testPointId']: (24155, str(item['configurationId'])) for item in targets
    }
    payload = {
        'planId': 218969, 'suiteId': 218977, 'email': 'tester@example.test',
        'identityId': GUID, 'sessionGeneration': generation, 'targets': targets,
    }
    return create_app().test_client(), payload


def server_point(index=0, tester_id=GUID):
    raw = point(24155, 'Server title', 'passed')
    raw.update(
        id=9000 + index, configuration={'id': index + 1, 'name': f'Config {index + 1}'},
        tester={'id': tester_id, 'displayName': 'Server-confirmed name'} if tester_id else None,
    )
    raw['testCaseReference']['assignedTo'] = {'displayName': 'Case owner', 'id': GUID}
    raw['results']['lastResultDetails'] = {'runBy': {'displayName': 'Last executor', 'id': GUID}}
    return raw


@pytest.mark.parametrize('size', [1, 204, 411, 798])
def test_real_http_budget_and_preservation(config, monkeypatch, size):
    client, payload = assignment_request(monkeypatch, size)
    patch = Mock(return_value=page([server_point(index) for index in range(size)]))
    get = Mock(return_value=page([server_point(index) for index in range(size)]))
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    monkeypatch.setattr('services.ado_client.requests.get', get)
    response = client.post('/api/test-plans/assign-tester', json=payload)
    assert response.status_code == 200
    patch.assert_called_once()
    get.assert_called_once()
    assert patch.call_args.kwargs['json'] == [
        {'id': item['testPointId'], 'tester': {'id': GUID}} for item in payload['targets']
    ]
    assert '/Suites/218977/TestPoint' in patch.call_args.args[0]
    assert not patch.call_args.args[0].endswith('/24155')
    assert response.json['counts']['assigned'] == size
    assert response.json['diagnostics']['verificationGetRequests'] == 1
    for index, actual in enumerate(response.json['testPoints']):
        assert actual['outcome'] == 'Passed'
        assert actual['configurationId'] == index + 1
        assert actual['tester'] == 'Server-confirmed name'


@pytest.mark.parametrize('actual_id', [None, '00000000-0000-0000-0000-000000000001'])
def test_patch_echo_is_not_proof_of_persistence(config, monkeypatch, actual_id):
    client, payload = assignment_request(monkeypatch, current_id=GUID)
    patch = Mock(return_value=page([server_point()]))
    get = Mock(return_value=page([server_point(tester_id=actual_id)]))
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    monkeypatch.setattr('services.ado_client.requests.get', get)
    response = client.post('/api/test-plans/assign-tester', json=payload)
    assert response.status_code == 207
    assert response.json['counts']['assigned'] == 0
    assert response.json['counts']['failed'] == 1
    assert response.json['counts']['unverified'] == 0
    assert response.json['testPoints'][0]['testerId'] == actual_id
    if actual_id is None:
        assert response.json['testPoints'][0]['tester'] == ''
    patch.assert_called_once()
    get.assert_called_once()


def test_partial_results_are_mutually_exclusive(config, monkeypatch):
    client, payload = assignment_request(monkeypatch, 4)
    missing_identity = server_point(2)
    del missing_identity['tester']
    monkeypatch.setattr('services.ado_client.requests.patch', Mock(return_value=page([])))
    monkeypatch.setattr('services.ado_client.requests.get', Mock(return_value=page([
        server_point(), server_point(1, None), missing_identity,
    ])))
    response = client.post('/api/test-plans/assign-tester', json=payload)
    assert response.status_code == 207
    counts = response.json['counts']
    assert counts['assigned'] == 1 and counts['failed'] == 1 and counts['unverified'] == 2
    assert sum(counts[name] for name in ['assigned', 'alreadyAssigned', 'failed', 'unverified']) == counts['targeted']
    ids = [item['testPointId'] for name in ['assigned', 'failed', 'unverified'] for item in response.json[name]]
    assert len(ids) == len(set(ids)) == 4


def test_verification_paginates_collectively(config, monkeypatch):
    client, payload = assignment_request(monkeypatch, 2)
    monkeypatch.setattr('services.ado_client.requests.patch', Mock(return_value=page([])))
    get = Mock(side_effect=[page([server_point()], 'next'), page([server_point(1)])])
    monkeypatch.setattr('services.ado_client.requests.get', get)
    response = client.post('/api/test-plans/assign-tester', json=payload)
    assert response.status_code == 200
    assert response.json['counts']['assigned'] == 2
    assert response.json['diagnostics']['verificationGetRequests'] == 2
    assert get.call_args.kwargs['params']['continuationToken'] == 'next'


@pytest.mark.parametrize('status', [400, 401, 403, 404])
def test_permanent_patch_failure_still_reads_actual_data_without_retry(config, monkeypatch, status):
    client, payload = assignment_request(monkeypatch)
    upstream = requests.Response()
    upstream.status_code = status
    patch = Mock(side_effect=requests.HTTPError('secret upstream text', response=upstream))
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    monkeypatch.setattr('services.ado_client.requests.get', Mock(return_value=page([server_point(tester_id=None)])))
    result = client.post('/api/test-plans/assign-tester', json=payload)
    assert result.status_code == 207
    assert result.json['counts']['failed'] == 1
    assert 'secret' not in result.text
    assert result.json['testPoints'][0]['tester'] == ''
    patch.assert_called_once()


def test_ambiguous_timeout_reconciles_without_duplicate_write(config, monkeypatch):
    client, payload = assignment_request(monkeypatch)
    patch = Mock(side_effect=requests.Timeout('secret'))
    get = Mock(return_value=page([server_point()]))
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    monkeypatch.setattr('services.ado_client.requests.get', get)
    result = client.post('/api/test-plans/assign-tester', json=payload)
    assert result.status_code == 200
    assert result.json['counts']['assigned'] == 1
    patch.assert_called_once()
    get.assert_called_once()


def test_verification_network_failure_is_unverified_not_success(config, monkeypatch):
    client, payload = assignment_request(monkeypatch)
    monkeypatch.setattr('services.ado_client.requests.patch', Mock(return_value=page([server_point()])))
    get = Mock(side_effect=requests.Timeout('secret'))
    monkeypatch.setattr('services.ado_client.requests.get', get)
    monkeypatch.setattr('routes.test_plan_routes.time.sleep', Mock())
    result = client.post('/api/test-plans/assign-tester', json=payload)
    assert result.status_code == 207
    assert result.json['counts']['unverified'] == 1
    assert result.json['counts']['failed'] == 0
    assert get.call_count == 2


def test_payload_size_splits_only_after_explicit_rejection(config, monkeypatch):
    client, payload = assignment_request(monkeypatch, 4)
    upstream = requests.Response()
    upstream.status_code = 413
    patch = Mock(side_effect=[requests.HTTPError(response=upstream), page([]), page([])])
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    monkeypatch.setattr('services.ado_client.requests.get', Mock(return_value=page([server_point(i) for i in range(4)])))
    result = client.post('/api/test-plans/assign-tester', json=payload)
    assert result.status_code == 200
    assert [len(call.kwargs['json']) for call in patch.call_args_list] == [4, 2, 2]
    assert result.json['diagnostics']['batches'] == 2


def test_rate_limit_respects_retry_after(config, monkeypatch):
    client, payload = assignment_request(monkeypatch)
    upstream = requests.Response()
    upstream.status_code = 429
    upstream.headers['Retry-After'] = '3'
    patch = Mock(side_effect=[requests.HTTPError(response=upstream), page([])])
    sleep = Mock()
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    monkeypatch.setattr('services.ado_client.requests.get', Mock(return_value=page([server_point()])))
    monkeypatch.setattr('routes.test_plan_routes.time.sleep', sleep)
    result = client.post('/api/test-plans/assign-tester', json=payload)
    assert result.status_code == 200
    sleep.assert_called_once_with(3)
    assert patch.call_count == 2


def test_wrong_mapping_or_session_prevents_any_write(config, monkeypatch):
    client, payload = assignment_request(monkeypatch)
    patch = Mock()
    monkeypatch.setattr('services.ado_client.requests.patch', patch)
    payload['targets'][0]['testPointId'] = 24155
    assert client.post('/api/test-plans/assign-tester', json=payload).status_code == 409
    payload['targets'][0]['testPointId'] = 9000
    payload['sessionGeneration'] -= 1
    assert client.post('/api/test-plans/assign-tester', json=payload).status_code == 409
    patch.assert_not_called()


@pytest.mark.parametrize('tester, known, label', [
    (None, True, ''),
    ({}, True, ''),
    ({'displayName': 'Name without identity'}, False, 'Name without identity'),
    ({'id': GUID}, True, GUID),
])
def test_tester_mapping_requires_point_identity_not_case_owner(config, tester, known, label):
    raw = server_point()
    raw['tester'] = tester
    actual = AdoClient(config)._format_test_points([raw], {}, resolve_titles=False)[0]
    assert actual['testerKnown'] is known
    assert actual['tester'] == label
    assert actual['tester'] not in ('Case owner', 'Last executor')


def test_point_tester_includes_email_when_already_returned_by_ado(config):
    raw = server_point()
    raw["tester"] = {"id": GUID, "displayName": "Example Tester", "uniqueName": "tester@example.test"}
    point = AdoClient(config)._format_test_points([raw], {}, resolve_titles=False)[0]
    assert point["tester"] == "Example Tester"
    assert point["testerId"] == GUID
    assert point["testerEmail"] == "tester@example.test"


def test_assignment_reuses_and_closes_one_http_session(config, monkeypatch):
    client, payload = assignment_request(monkeypatch)
    sessions = []
    def patch_http(session, *args, **kwargs):
        sessions.append(session)
        return page([server_point()])
    def get_http(session, *args, **kwargs):
        sessions.append(session)
        return page([server_point()])
    close = Mock()
    monkeypatch.setattr(requests.Session, 'patch', patch_http)
    monkeypatch.setattr(requests.Session, 'get', get_http)
    monkeypatch.setattr(requests.Session, 'close', close)
    response = client.post('/api/test-plans/assign-tester', json=payload)
    assert response.status_code == 200
    assert len(sessions) == 2 and sessions[0] is sessions[1]
    close.assert_called_once()


def test_large_verification_avoids_long_id_filter_urls(config, monkeypatch):
    client, payload = assignment_request(monkeypatch, 798)
    monkeypatch.setattr('services.ado_client.requests.patch', Mock(return_value=page([])))
    get = Mock(return_value=page([server_point(i) for i in range(798)]))
    monkeypatch.setattr('services.ado_client.requests.get', get)
    response = client.post('/api/test-plans/assign-tester', json=payload)
    assert response.status_code == 200
    assert 'testPointIds' not in get.call_args.kwargs['params']


def test_partial_paginated_verification_preserves_confirmed_successes(config, monkeypatch):
    client, payload = assignment_request(monkeypatch, 2)
    upstream = requests.Response()
    upstream.status_code = 403
    monkeypatch.setattr('services.ado_client.requests.patch', Mock(return_value=page([])))
    get = Mock(side_effect=[page([server_point()], 'next'), requests.HTTPError(response=upstream)])
    monkeypatch.setattr('services.ado_client.requests.get', get)
    result = client.post('/api/test-plans/assign-tester', json=payload)
    assert result.status_code == 207
    assert result.json['counts']['assigned'] == 1
    assert result.json['counts']['unverified'] == 1
    assert len(result.json['testPoints']) == 1
    assert '_partialPoints' not in result.json['diagnostics']
