(() => {
  'use strict';

  const PLAYLIST_VERSION = '2.0';
  const PROJECT_NAME = 'AspenHysys';
  const NAMESPACE = 'AHProject.TestCases';
  const CLASS_NAME = 'ProductTestCase';
  const SCRIPT_PREFIX = 'VSTS';
  const scriptPattern = new RegExp(`^${SCRIPT_PREFIX}([0-9]+)$`);
  const normalizeId = (id) => String(id ?? '').trim().replace(/^0+(?=[0-9])/, '');

  const validateSelection = (rows) => {
    const methods = new Map();
    const exclusions = new Map();
    for (const row of rows) {
      const id = normalizeId(row.testCaseId);
      const method = String(row.automationScriptName ?? '').trim();
      const match = scriptPattern.exec(method);
      if (!method) {
        exclusions.set(id, 'Automation Script Name is missing.');
      } else if (!match) {
        exclusions.set(id, `Automation Script Name must use ${SCRIPT_PREFIX} followed by digits.`);
      } else if (normalizeId(match[1]) !== id) {
        exclusions.set(id, 'Automation Script Name does not match the Test Case ID.');
      } else if (!methods.has(id)) {
        methods.set(id, method);
      }
    }
    return {
      methods: [...methods.values()],
      exclusions: [...exclusions].filter(([id]) => !methods.has(id)),
    };
  };

  const indentXml = (element, depth = 0) => {
    const children = [...element.children];
    if (!children.length) return;
    for (const child of children) {
      child.before(`\n${'  '.repeat(depth + 1)}`);
      indentXml(child, depth + 1);
    }
    element.append(`\n${'  '.repeat(depth)}`);
  };

  const buildPlaylist = (methods) => {
    if (!methods.length) throw new Error('No valid Silk4Net test cases selected.');

    const xmlDocument = document.implementation.createDocument(null, 'Playlist');
    const root = xmlDocument.documentElement;
    root.setAttribute('Version', PLAYLIST_VERSION);

    const appendElement = (parent, tag, attributes) => {
      const element = xmlDocument.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
      parent.appendChild(element);
      return element;
    };
    const rule = (parent, match) => appendElement(parent, 'Rule', { Match: match });
    const property = (parent, name, value) => appendElement(parent, 'Property',
      value === undefined ? { Name: name } : { Name: name, Value: value });

    const includes = appendElement(root, 'Rule', { Name: 'Includes', Match: 'Any' });
    const solution = rule(includes, 'All');
    property(solution, 'Solution');
    const project = rule(rule(solution, 'Any'), 'All');
    property(project, 'Project', PROJECT_NAME);
    const namespace = rule(rule(project, 'Any'), 'All');
    property(namespace, 'Namespace', NAMESPACE);
    const testClass = rule(rule(namespace, 'Any'), 'All');
    property(testClass, 'Class', CLASS_NAME);
    const tests = rule(testClass, 'Any');
    for (const method of methods) {
      const test = rule(tests, 'All');
      property(test, 'TestWithNormalizedFullyQualifiedName', `${NAMESPACE}.${CLASS_NAME}.${method}`);
      property(rule(test, 'Any'), 'DisplayName', method);
    }

    indentXml(root);
    return {
      label: 'Silk4Net',
      className: CLASS_NAME,
      fileName: 'Silk4Net_Playlist.playlist',
      xml: new XMLSerializer().serializeToString(xmlDocument) + '\n',
      total: methods.length,
    };
  };

  window.Silk4NetPlaylist = { validateSelection, buildPlaylist };
})();
