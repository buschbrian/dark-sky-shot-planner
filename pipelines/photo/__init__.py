"""Night-photo pipeline: plate-solve a photo locally, label it, measure its skyline.

Local tool, not part of the published site build: it needs astrometry.net's
``solve-field`` (``brew install astrometry-net``) and its index files. The
skyline it measures becomes a horizon profile under config/horizon-profiles/.
"""
