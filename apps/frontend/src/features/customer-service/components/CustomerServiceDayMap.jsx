import { useEffect, useRef, useState } from 'react'
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material'
import { useTheme } from '@mui/material/styles'
import LocationOffOutlinedIcon from '@mui/icons-material/LocationOffOutlined'
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded'
import {
  googleMapsMapId, isGoogleMapsConfigured, loadGoogleMaps, onGoogleMapsAuthFailure,
} from '../services/googleMapsLoader.js'
import {
  dayMapStops, googleMapsDayLabel, googleMapsDayUrl, googleMapsStopLimit, missingLocationText,
} from '../utils/dayMap.js'
import { labelColor } from '../utils/labelColor.js'

// Riverside County, where the visits are, for a day with no pin.
const defaultCenter = { lat: 33.75, lng: -117.2 }
const toLatLng = (coordinates) => ({ lat: coordinates.latitude, lng: coordinates.longitude })

// Calendar → Day view map (11 Dec 2026, plan B1): one numbered pin per visit in its technician's
// color, a dashed line joining each technician's visits in order, and the visits without a
// location below. A pin opens the same visit detail as the Calendar; the selected visit's pin is
// larger. Without a key, or when Google refuses it, the day still opens in Google Maps.
// day: dayMapVisits(); colorMode: 'light' or 'dark' (the map is drawn for one, so a change remounts it).
export default function CustomerServiceDayMap({ day, selectedId, onSelectVisit, colorMode = 'light' }) {
  const theme = useTheme()
  const palette = theme.colorSchemes?.[colorMode]?.palette ?? theme.palette
  const container = useRef(null)
  const mapRef = useRef(null)
  const drawn = useRef([])
  const fitted = useRef('')
  const select = useRef(onSelectVisit)
  const [state, setState] = useState(isGoogleMapsConfigured ? 'loading' : 'off')

  useEffect(() => { select.current = onSelectVisit })

  useEffect(() => {
    if (!isGoogleMapsConfigured) return undefined
    let current = true
    const stopListening = onGoogleMapsAuthFailure(() => { if (current) setState('error') })
    loadGoogleMaps()
      .then(async (maps) => {
        const [{ Map }] = await Promise.all([maps.importLibrary('maps'), maps.importLibrary('marker')])
        if (!current || !container.current) return
        mapRef.current = new Map(container.current, {
          mapId: googleMapsMapId,
          center: defaultCenter,
          zoom: 9,
          colorScheme: colorMode === 'dark' ? 'DARK' : 'LIGHT',
          disableDefaultUI: true,
          zoomControl: true,
          fullscreenControl: true,
          clickableIcons: false,
        })
        setState('ready')
      })
      .catch(() => { if (current) setState('error') })
    return () => {
      current = false
      stopListening()
      clear(drawn.current)
      drawn.current = []
      mapRef.current = null
    }
  }, [colorMode])

  // The pins and lines are drawn again when the day, the filters or the selected visit change;
  // the map only moves to fit them when the visits themselves change.
  useEffect(() => {
    const map = mapRef.current
    const maps = window.google?.maps
    if (state !== 'ready' || !map || !maps?.marker) return
    clear(drawn.current)
    drawn.current = []
    const neutral = { main: palette.text.secondary, dark: palette.text.primary, contrastText: palette.background.paper }
    const colorOf = (key) => (key && palette[key]?.main ? palette[key] : neutral)

    // By road: a solid line like Google Maps. Without a saved route: straight and dashed.
    for (const route of day.routes) {
      const strokeColor = colorOf(route.color).main
      for (const segment of route.segments) {
        drawn.current.push(new maps.Polyline(segment.byRoad
          ? { map, path: segment.path.map(toLatLng), strokeColor, strokeOpacity: 0.85, strokeWeight: 5 }
          : {
            map,
            path: segment.path.map(toLatLng),
            strokeOpacity: 0,
            icons: [{
              icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.9, strokeColor, scale: 3 },
              offset: '0',
              repeat: '14px',
            }],
          }))
      }
    }
    for (const pin of day.pins) {
      const selected = pin.id === selectedId
      const marker = new maps.marker.AdvancedMarkerElement({
        map,
        position: toLatLng(pin.coordinates),
        content: pinElement(pin, colorOf(pin.color), selected),
        title: pin.title,
        zIndex: selected ? 1000 : pin.number,
        gmpClickable: true,
      })
      marker.addEventListener('gmp-click', () => select.current?.(pin.id))
      drawn.current.push(marker)
    }

    const visits = `${day.date}|${day.pins.map((pin) => pin.id).join(',')}`
    if (fitted.current !== visits) {
      fitted.current = visits
      if (day.pins.length === 1) {
        map.setCenter(toLatLng(day.pins[0].coordinates))
        map.setZoom(13)
      } else if (day.pins.length > 1) {
        const bounds = new maps.LatLngBounds()
        for (const pin of day.pins) bounds.extend(toLatLng(pin.coordinates))
        map.fitBounds(bounds, 56)
      }
    }
  }, [state, day, selectedId, palette])

  const url = googleMapsDayUrl(day.pins)
  const missing = missingLocationText(day.missing)

  return (
    <Stack spacing={1.25} className="service-day-map" component="section" aria-label="Map of the day's visits">
      {state === 'off' || state === 'error' ? (
        <Alert severity={state === 'off' ? 'info' : 'warning'}>
          {state === 'off' ? 'The map needs a Google Maps key before it can show here.' : 'The map could not load.'}
          {url ? ' You can still open the day in Google Maps.' : ''}
        </Alert>
      ) : (
        <Box sx={{ position: 'relative', height: 440, borderRadius: 2, overflow: 'hidden', border: 1, borderColor: 'divider' }}>
          <Box ref={container} sx={{ position: 'absolute', inset: 0 }} />
          {state === 'loading' && (
            <Stack role="status" sx={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' }}>
              <CircularProgress size={24} aria-label="Loading the map" />
            </Stack>
          )}
        </Box>
      )}

      {day.pins.length === 0 && day.missing.length === 0 && (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>No visits on this day.</Typography>
      )}

      {day.technicians.length > 0 && (
        <Stack component="ul" direction="row" useFlexGap aria-label="Technicians on the map"
          sx={{ flexWrap: 'wrap', gap: 1.5, listStyle: 'none', p: 0, m: 0 }}>
          {day.technicians.map((person) => (
            <Typography key={person.id} component="li" variant="body2" sx={{ color: 'text.secondary', display: 'flex', alignItems: 'center' }}>
              <Box component="span" aria-hidden="true"
                sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: `${person.color}.main`, mr: 0.75 }} />
              {person.name} · {person.visits} {person.visits === 1 ? 'visit' : 'visits'}
            </Typography>
          ))}
        </Stack>
      )}

      {day.routes.some((route) => route.segments.some((segment) => !segment.byRoad)) && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>
          A dashed line joins visits whose route by road is not saved yet.
        </Typography>
      )}

      {missing && (
        <Typography variant="body2" sx={{ color: (theme) => labelColor(theme, 'warning'), display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <LocationOffOutlinedIcon fontSize="small" />{missing}
        </Typography>
      )}

      {url && (
        <Box>
          <Button size="small" variant="outlined" href={url} target="_blank" rel="noopener noreferrer"
            startIcon={<OpenInNewRoundedIcon />}>
            {googleMapsDayLabel(day)}
          </Button>
          {dayMapStops(day.pins).length > googleMapsStopLimit && (
            <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
              Google Maps opens the first {googleMapsStopLimit} visits.
            </Typography>
          )}
        </Box>
      )}
    </Stack>
  )
}

// A round pin with the visit's number in its technician's color; the selected one is larger.
// Pins at the same point sit side by side, centered on it.
function pinElement(pin, color, selected) {
  const element = document.createElement('div')
  const size = selected ? 34 : 26
  const shift = (pin.place.index - (pin.place.count - 1) / 2) * 30
  Object.assign(element.style, {
    transform: shift ? `translateX(${shift}px)` : '',
    width: `${size}px`,
    height: `${size}px`,
    borderRadius: '50%',
    display: 'grid',
    placeItems: 'center',
    background: color.main,
    color: color.contrastText,
    border: `2px solid ${color.dark ?? color.main}`,
    boxShadow: '0 1px 4px rgba(15, 23, 42, 0.35)',
    font: `700 ${selected ? 15 : 13}px/1 system-ui, sans-serif`,
    cursor: 'pointer',
  })
  element.textContent = String(pin.number)
  return element
}

// Takes pins and lines off the map.
function clear(items) {
  for (const item of items) {
    if (typeof item.setMap === 'function') item.setMap(null)
    else item.map = null
  }
}
