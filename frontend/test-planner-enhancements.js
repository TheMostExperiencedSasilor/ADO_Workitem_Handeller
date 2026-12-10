(() => {
  'use strict';

  const PRODUCT_CLASS = 'ProductTestCase';
  const SAMPLE_CLASS = 'ClassSampleTest';
  const SAMPLE_PRODUCT_AREA = 'Sample Files_HYSYS';
  const PROJECT = 'AspenHYSYS';
  const NAMESPACE = 'TestCases';

  const escapeXmlValue = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

  const testMethodName = (id) => {
    const text = String(id ?? '').trim();
    return /^VSTS[A-Za-z0-9]+$/i.test(text) ? text : `VSTS${text.replace(/\D/g, '')}`;
  };

  const isSampleProductArea = (productArea) =>
    String(productArea || '').trim().toLowerCase() === SAMPLE_PRODUCT_AREA.toLowerCase();

  const buildTestRule = (methodName, className, indent) => {
    const fqn = `${NAMESPACE}.${className}.${methodName}`;
    return [
      `${indent}<Rule Match="All">`,
      `${indent}  <Property Name="TestWithNormalizedFullyQualifiedName" Value="${escapeXmlValue(fqn)}" />`,
      `${indent}  <Rule Match="Any">`,
      `${indent}    <Property Name="DisplayName" Value="${escapeXmlValue(methodName)}" />`,
      `${indent}  </Rule>`,
      `${indent}</Rule>`,
    ];
  };

  const buildPlaylistXml = (rows, className) => {
    const unique = new Map();
    rows.forEach((row) => {
      const methodName = testMethodName(row.testCaseId);
      if (!methodName || methodName === 'VSTS') return;
      const key = methodName.toLowerCase();
      if (!unique.has(key)) unique.set(key, { ...row, methodName });
    });

    const items = [...unique.values()];
    const lines = [
      '<Playlist Version="2.0">',
      '  <Rule Name="Includes" Match="Any">',
      '    <Rule Match="All">',
      '      <Property Name="Solution" />',
      '      <Rule Match="Any">',
      '        <Rule Match="All">',
      `          <Property Name="Project" Value="${escapeXmlValue(PROJECT)}" />`,
      '          <Rule Match="Any">',
      '            <Rule Match="All">',
      `              <Property Name="Namespace" Value="${escapeXmlValue(NAMESPACE)}" />`,
      '              <Rule Match="Any">',
      '                <Rule Match="All">',
      `                  <Property Name="Class" Value="${escapeXmlValue(className)}" />`,
      '                  <Rule Match="Any">',
    ];

    items.forEach((item) => lines.push(...buildTestRule(item.methodName, className, '                    ')));
    lines.push(
      '                  </Rule>',
      '                </Rule>',
      '              </Rule>',
      '            </Rule>',
      '          </Rule>',
      '        </Rule>',
      '      </Rule>',
      '    </Rule>',
      '  </Rule>',
      '</Playlist>',
    );

    return { xml: lines.join('\r\n') + '\r\n', total: items.length };
  };

  const buildPlaylistSet = (rows) => {
    const unique = new Map();
    rows.forEach((row) => {
      const methodName = testMethodName(row.testCaseId);
      if (!methodName || methodName === 'VSTS') return;
      const key = methodName.toLowerCase();
      if (!unique.has(key)) unique.set(key, { ...row, methodName });
    });

    const items = [...unique.values()];
    const sampleRows = items.filter((row) => isSampleProductArea(row.productArea));
    const normalRows = items.filter((row) => !isSampleProductArea(row.productArea));
    const mixed = sampleRows.length > 0 && normalRows.length > 0;
    const playlists = [];

    if (normalRows.length) {
      const generated = buildPlaylistXml(normalRows, PRODUCT_CLASS);
      playlists.push({
        kind: 'normal',
        label: 'Non-sample',
        className: PRODUCT_CLASS,
        fileName: mixed ? 'Playlist_NonSample.playlist' : 'Playlist.playlist',
        ...generated,
      });
    }
    if (sampleRows.length) {
      const generated = buildPlaylistXml(sampleRows, SAMPLE_CLASS);
      playlists.push({
        kind: 'sample',
        label: 'Sample',
        className: SAMPLE_CLASS,
        fileName: mixed ? 'Playlist_Sample.playlist' : 'Playlist.playlist',
        ...generated,
      });
    }

    return playlists;
  };

  window.TestPlannerEnhancements = { isSampleProductArea, buildPlaylistSet, buildPlaylistXml, testMethodName };

  const initialize = () => {
    const panel = document.querySelector('#testResultsPlannerPanel');
    const framework = document.querySelector('#plannerPlaylistFramework');
    const generateButton = document.querySelector('#plannerGeneratePlaylistButton');
    const openPreviewButton = document.querySelector('#openPlaylistPreviewButton');
    const exportButton = document.querySelector('#exportPlaylistButton');
    const previewDialog = document.querySelector('#playlistPreviewDialog');
    const previewText = document.querySelector('#playlistPreviewText');
    const previewMeta = document.querySelector('#playlistPreviewMeta');
    const previewHeading = document.querySelector('#playlistPreviewHeading');
    const readyPanel = document.querySelector('#playlistReadyPanel');
    const readyMessage = document.querySelector('#playlistReadyMessage');
    const progressPanel = document.querySelector('#playlistProgressPanel');
    const progress = document.querySelector('#playlistProgress');
    const progressText = document.querySelector('#playlistProgressText');
    const plannerStatus = document.querySelector('#plannerSuiteStatus');
    const validation = document.querySelector('#silk4netPlaylistValidation');
    const warning = document.querySelector('#silk4netPlaylistWarning');
    const exclusionsList = document.querySelector('#silk4netPlaylistExclusions');
    const acknowledgment = document.querySelector('#silk4netPlaylistAcknowledgment');
    const acceptExclusions = document.querySelector('#silk4netAcceptExclusions');
    const planner = window.TestPlannerPlaylist;
    if (!panel || !framework || !generateButton || !openPreviewButton || !exportButton || !planner) return false;

    let generatedPlaylists = [];
    let currentPreviewIndex = 0;
    let generation = 0;
    let playlistStatus = '';
    let generating = false;
    planner.generationStatus = () => generating ? 'generating' : generatedPlaylists.length ? 'ready' : 'idle';

    const variantSelect = document.createElement('select');
    variantSelect.id = 'playlistPreviewVariant';
    variantSelect.className = 'playlist-preview-variant';
    variantSelect.setAttribute('aria-label', 'Playlist preview');
    variantSelect.hidden = true;
    previewMeta?.insertAdjacentElement('beforebegin', variantSelect);

    const setPlannerStatus = (message, error = false) => {
      if (!plannerStatus) return;
      playlistStatus = message;
      plannerStatus.textContent = message;
      plannerStatus.classList.toggle('error', error);
      plannerStatus.classList.toggle('ok', !error && Boolean(message));
    };

    const resetPlaylist = () => {
      generation += 1;
      generating = false;
      generatedPlaylists = [];
      currentPreviewIndex = 0;
      readyPanel.hidden = true;
      progressPanel.hidden = true;
      validation.hidden = true;
      acceptExclusions.checked = false;
      generateButton.disabled = !planner.hasPlaylistSelection();
      if (playlistStatus && plannerStatus?.textContent === playlistStatus) setPlannerStatus('');
    };

    framework.addEventListener('change', resetPlaylist);
    window.addEventListener('planner-suite-loading', resetPlaylist);
    window.addEventListener('planner-selection-changed', () => {
      if (framework.value === 'silk4net') resetPlaylist();
    });

    const showExclusions = (exclusions, hasValidTests) => {
      validation.hidden = exclusions.length === 0;
      if (!exclusions.length) return;
      if (!hasValidTests) warning.textContent = 'None of the selected test cases have valid Silk4Net script names.';
      else if (exclusions.length === 1) warning.textContent = '1 selected test case has an invalid Silk4Net script name.';
      else warning.textContent = `${exclusions.length} selected test cases have invalid Silk4Net script names.`;
      acknowledgment.hidden = !hasValidTests;
      exclusionsList.replaceChildren(...exclusions.map(([id, reason]) => {
        const entry = document.createElement('li');
        entry.textContent = `Test Case ${id}: ${reason}`;
        return entry;
      }));
    };

    const renderPreview = () => {
      const playlist = generatedPlaylists[currentPreviewIndex];
      if (!playlist) return;
      previewHeading.textContent = framework.value === 'silk4net' ? 'Silk4Net Playlist Preview' : 'UFT Playlist Preview';
      previewText.textContent = playlist.xml;
      previewMeta.textContent = `${playlist.fileName} · ${playlist.total} test(s) · ${playlist.className}`;
      exportButton.textContent = generatedPlaylists.length > 1 ? `Export ${generatedPlaylists.length} Playlists` : 'Export Playlist';
    };

    variantSelect.addEventListener('change', () => {
      currentPreviewIndex = Number(variantSelect.value) || 0;
      renderPreview();
    });

    generateButton.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const selectedRows = planner.selectedPlaylistRows();
      if (!selectedRows.length) return;

      const request = ++generation;
      const silk4net = framework.value === 'silk4net';
      generateButton.disabled = true;
      generating = true;
      readyPanel.hidden = true;
      generatedPlaylists = [];
      try {
        if (silk4net) {
          const { methods, exclusions } = window.Silk4NetPlaylist.validateSelection(selectedRows);
          showExclusions(exclusions, methods.length > 0);
          if (!methods.length || (exclusions.length && !acceptExclusions.checked)) return;
          generatedPlaylists = [window.Silk4NetPlaylist.buildPlaylist(methods)];
        } else {
          progressPanel.hidden = false;
          progress.value = 15;
          progressText.textContent = '15%';
          setPlannerStatus(`Generating playlist${selectedRows.length === 1 ? '' : 's'} for ${selectedRows.length} selected test case(s)…`);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (request !== generation) return;
          generatedPlaylists = buildPlaylistSet(selectedRows);
          progress.value = 100;
          progressText.textContent = '100%';
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (request !== generation) return;
        }

        variantSelect.replaceChildren();
        generatedPlaylists.forEach((playlist, index) => {
          const option = document.createElement('option');
          option.value = String(index);
          option.textContent = `${playlist.label} — ${playlist.total} test(s)`;
          variantSelect.appendChild(option);
        });
        variantSelect.hidden = generatedPlaylists.length <= 1;

        const normal = generatedPlaylists.find((playlist) => playlist.kind === 'normal');
        const sample = generatedPlaylists.find((playlist) => playlist.kind === 'sample');
        readyMessage.textContent = generatedPlaylists.length === 2
          ? `2 playlists generated — ${normal?.total || 0} non-sample test(s) and ${sample?.total || 0} sample test(s).`
          : `${generatedPlaylists[0]?.label || 'UFT'} playlist generated — ${generatedPlaylists[0]?.total || 0} test(s).`;
        readyPanel.hidden = false;
        const frameworkName = silk4net ? 'Silk4Net' : 'UFT';
        setPlannerStatus(generatedPlaylists.length === 2
          ? 'Two UFT playlists generated successfully.' : `${frameworkName} playlist generated successfully.`);
      } catch {
        progressPanel.hidden = true;
        setPlannerStatus('Could not generate the playlist.', true);
      } finally {
        if (request === generation) {
          generating = false;
          generateButton.disabled = !planner.hasPlaylistSelection();
        }
      }
    }, true);

    openPreviewButton.addEventListener('click', (event) => {
      if (!generatedPlaylists.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      currentPreviewIndex = 0;
      variantSelect.value = '0';
      renderPreview();
      const exportStatus = document.querySelector('#playlistExportStatus');
      if (exportStatus) exportStatus.textContent = '';
      if (typeof previewDialog.showModal === 'function') previewDialog.showModal();
      else previewDialog.setAttribute('open', '');
    }, true);

    const downloadPlaylist = (playlist) => {
      const blob = new Blob([`\uFEFF${playlist.xml}`], { type: 'application/xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = playlist.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    };

    exportButton.addEventListener('click', async (event) => {
      if (!generatedPlaylists.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const exportStatus = document.querySelector('#playlistExportStatus');
      try {
        if (generatedPlaylists.length > 1 && typeof window.showDirectoryPicker === 'function') {
          if (exportStatus) exportStatus.textContent = 'Choose a folder for both playlists…';
          const directory = await window.showDirectoryPicker();
          for (const playlist of generatedPlaylists) {
            const handle = await directory.getFileHandle(playlist.fileName, { create: true });
            const writable = await handle.createWritable();
            await writable.write(new Blob([`\uFEFF${playlist.xml}`], { type: 'application/xml;charset=utf-8' }));
            await writable.close();
          }
          if (exportStatus) exportStatus.textContent = `Exported ${generatedPlaylists.length} playlists.`;
          return;
        }

        if (generatedPlaylists.length === 1 && typeof window.showSaveFilePicker === 'function') {
          const playlist = generatedPlaylists[0];
          if (exportStatus) exportStatus.textContent = 'Choose where to save the playlist…';
          const handle = await window.showSaveFilePicker({
            suggestedName: playlist.fileName,
            types: [{ description: 'Visual Studio Playlist', accept: { 'application/xml': ['.playlist'] } }],
          });
          const writable = await handle.createWritable();
          await writable.write(new Blob([`\uFEFF${playlist.xml}`], { type: 'application/xml;charset=utf-8' }));
          await writable.close();
          if (exportStatus) exportStatus.textContent = `Exported ${handle.name || playlist.fileName}.`;
          return;
        }

        generatedPlaylists.forEach((playlist, index) => setTimeout(() => downloadPlaylist(playlist), index * 180));
        if (exportStatus) exportStatus.textContent = generatedPlaylists.length > 1
          ? 'Started both playlist downloads.'
          : 'Playlist download started.';
      } catch (error) {
        if (exportStatus) exportStatus.textContent = error?.name === 'AbortError' ? 'Export cancelled.' : (error?.message || 'Export failed.');
      }
    }, true);

    return true;
  };

  let attempts = 0;
  const waitForPlanner = () => {
    if (initialize()) return;
    attempts += 1;
    if (attempts < 60) setTimeout(waitForPlanner, 100);
  };
  waitForPlanner();
})();
